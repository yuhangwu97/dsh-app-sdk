package dshapp

import (
	"context"
	"errors"
	"slices"
)

// Step transforms the current state. A false When selects Otherwise, or
// preserves the state if Otherwise is nil. Predicates should be pure.
type Step[S any] struct {
	Name      string
	Run       func(context.Context, S) (S, error)
	When      func(S) bool
	Otherwise func(context.Context, S) (S, error)
}

// Workflow is a reusable, local sequence of typed steps. It stores no run state.
type Workflow[S any] struct{ steps []Step[S] }

// StepError identifies the failed step. Use errors.As or errors.Is for the cause.
type StepError struct {
	Step string
	Err  error
}

func (e *StepError) Error() string { return "dshapp workflow failed at " + e.Step }
func (e *StepError) Unwrap() error { return e.Err }

// NewWorkflow validates the entire definition before any step can run.
func NewWorkflow[S any](steps ...Step[S]) (*Workflow[S], error) {
	if len(steps) == 0 {
		return nil, errors.New("dshapp workflow needs at least one step")
	}
	names := make(map[string]bool, len(steps))
	for _, step := range steps {
		if !nonempty(step.Name) || names[step.Name] || step.Run == nil || (step.Otherwise != nil && step.When == nil) {
			return nil, errors.New("dshapp workflow needs unique named steps with valid callbacks")
		}
		names[step.Name] = true
	}
	return &Workflow[S]{steps: slices.Clone(steps)}, nil
}

// Run stops on the first error or cancellation and returns the zero value on
// failure. No steps are retried or rolled back. Use fresh mutable state per run.
func (w *Workflow[S]) Run(ctx context.Context, initial S) (S, error) {
	var zero S
	if w == nil || len(w.steps) == 0 || ctx == nil {
		return zero, errors.New("dshapp expected a workflow and context")
	}
	state := initial
	for _, step := range w.steps {
		if err := ctx.Err(); err != nil {
			return zero, err
		}
		execute := step.Run
		if step.When != nil && !step.When(state) {
			execute = step.Otherwise
		}
		if err := ctx.Err(); err != nil {
			return zero, err
		}
		if execute == nil {
			continue
		}
		next, err := execute(ctx, state)
		if err != nil {
			return zero, &StepError{Step: step.Name, Err: err}
		}
		state = next
	}
	if err := ctx.Err(); err != nil {
		return zero, err
	}
	return state, nil
}
