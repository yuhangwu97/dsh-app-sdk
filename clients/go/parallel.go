package dshapp

import (
	"context"
	"errors"
	"slices"
	"sync"
)

// DefaultConcurrency is the number of active tasks per parallel group when
// concurrency is zero, matching the TypeScript workflow().parallel() default.
const DefaultConcurrency = 4

// Task is one named, independent read in a parallel group. Every task receives
// the same input; treat it as read-only.
type Task[S, R any] struct {
	Name string
	Run  func(context.Context, S) (R, error)
}

// TaskError identifies the parallel task that failed first. Use errors.As or
// errors.Is for the cause.
type TaskError struct {
	Task string
	Err  error
}

func (e *TaskError) Error() string { return "dshapp parallel task failed: " + e.Task }
func (e *TaskError) Unwrap() error { return e.Err }

// ParallelGroup is a reusable, validated set of named tasks with bounded
// concurrency. It stores no run state and may be run concurrently.
type ParallelGroup[S, R any] struct {
	tasks       []Task[S, R]
	concurrency int
}

// NewParallel validates the group before any task can run. Pass zero to use
// DefaultConcurrency; negative values are rejected.
func NewParallel[S, R any](concurrency int, tasks ...Task[S, R]) (*ParallelGroup[S, R], error) {
	if concurrency < 0 {
		return nil, errors.New("dshapp parallel concurrency must be a positive integer")
	}
	if concurrency == 0 {
		concurrency = DefaultConcurrency
	}
	if len(tasks) == 0 {
		return nil, errors.New("dshapp parallel needs at least one named task")
	}
	names := make(map[string]bool, len(tasks))
	for _, task := range tasks {
		if !nonempty(task.Name) || names[task.Name] || task.Run == nil {
			return nil, errors.New("dshapp parallel needs unique named tasks with valid callbacks")
		}
		names[task.Name] = true
	}
	return &ParallelGroup[S, R]{tasks: slices.Clone(tasks), concurrency: concurrency}, nil
}

// Parallel validates and runs tasks once. See ParallelGroup.Run.
func Parallel[S, R any](ctx context.Context, input S, concurrency int, tasks ...Task[S, R]) (map[string]R, error) {
	group, err := NewParallel(concurrency, tasks...)
	if err != nil {
		return nil, err
	}
	return group.Run(ctx, input)
}

// Run starts at most the configured number of tasks at a time, in declaration
// order, and returns every result keyed by task name. On the first failure it
// cancels the context passed to active siblings, skips queued tasks, waits for
// started tasks to return and then reports the original failure as *TaskError.
// Caller cancellation follows the same cleanup path and returns ctx.Err().
// Tasks that ignore their context may delay completion.
func (g *ParallelGroup[S, R]) Run(ctx context.Context, input S) (map[string]R, error) {
	if g == nil || len(g.tasks) == 0 || ctx == nil {
		return nil, errors.New("dshapp expected a parallel group and context")
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	results := make([]R, len(g.tasks))
	var (
		mu     sync.Mutex
		next   int
		first  error
		wg     sync.WaitGroup
		active = min(g.concurrency, len(g.tasks))
	)
	claim := func() (int, bool) {
		mu.Lock()
		defer mu.Unlock()
		if runCtx.Err() != nil || next >= len(g.tasks) {
			return 0, false
		}
		index := next
		next++
		return index, true
	}
	wg.Add(active)
	for w := 0; w < active; w++ {
		go func() {
			defer wg.Done()
			for {
				index, ok := claim()
				if !ok {
					return
				}
				task := g.tasks[index]
				value, err := task.Run(runCtx, input)
				if err != nil {
					mu.Lock()
					// Caller cancellation that came first takes precedence, like
					// AbortSignal.any in the TypeScript runtime.
					if first == nil && ctx.Err() == nil {
						first = &TaskError{Task: task.Name, Err: err}
					}
					mu.Unlock()
					cancel()
					continue
				}
				results[index] = value
			}
		}()
	}
	// Join active tasks so their cleanup finishes before Run returns.
	wg.Wait()
	if first != nil {
		return nil, first
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	out := make(map[string]R, len(g.tasks))
	for i, task := range g.tasks {
		out[task.Name] = results[i]
	}
	return out, nil
}

// ParallelStep adapts a group to a workflow Step. merge combines the current
// state with the keyed results to produce the next state. A nil group or merge
// yields a step that NewWorkflow rejects.
func ParallelStep[S, R any](name string, group *ParallelGroup[S, R], merge func(S, map[string]R) (S, error)) Step[S] {
	step := Step[S]{Name: name}
	if group == nil || merge == nil {
		return step
	}
	step.Run = func(ctx context.Context, state S) (S, error) {
		results, err := group.Run(ctx, state)
		if err != nil {
			var zero S
			return zero, err
		}
		return merge(state, results)
	}
	return step
}
