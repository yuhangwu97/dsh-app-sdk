package dshapp

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestParallelPreservesKeysAndPassesInput(t *testing.T) {
	type ctxKey struct{}
	ctx := context.WithValue(context.Background(), ctxKey{}, "shop")
	mk := func(name string, delay time.Duration) Task[int, string] {
		return Task[int, string]{Name: name, Run: func(c context.Context, n int) (string, error) {
			time.Sleep(delay)
			return c.Value(ctxKey{}).(string) + name + string(rune('0'+n)), nil
		}}
	}
	got, err := Parallel(ctx, 5, 2, mk("a", 20*time.Millisecond), mk("b", 0), mk("c", 5*time.Millisecond))
	want := map[string]string{"a": "shopa5", "b": "shopb5", "c": "shopc5"}
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, %v", got, err)
	}
}

func TestParallelBoundsConcurrency(t *testing.T) {
	for _, limit := range []int{1, 2, 3} {
		var active, peak atomic.Int32
		var order []string
		var mu sync.Mutex
		tasks := make([]Task[struct{}, int], 8)
		for i := range tasks {
			name := string(rune('a' + i))
			tasks[i] = Task[struct{}, int]{Name: name, Run: func(context.Context, struct{}) (int, error) {
				mu.Lock()
				order = append(order, name)
				mu.Unlock()
				n := active.Add(1)
				for {
					p := peak.Load()
					if n <= p || peak.CompareAndSwap(p, n) {
						break
					}
				}
				time.Sleep(10 * time.Millisecond)
				active.Add(-1)
				return 1, nil
			}}
		}
		group, err := NewParallel(limit, tasks...)
		if err != nil {
			t.Fatal(err)
		}
		got, err := group.Run(context.Background(), struct{}{})
		if err != nil || len(got) != 8 {
			t.Fatalf("got %v, %v", got, err)
		}
		if peak.Load() != int32(limit) {
			t.Fatalf("limit %d: peak concurrency %d", limit, peak.Load())
		}
		if limit == 1 && strings.Join(order, "") != "abcdefgh" {
			t.Fatalf("tasks did not start in declaration order: %v", order)
		}
	}
}

func TestParallelDefaultConcurrency(t *testing.T) {
	var active, peak atomic.Int32
	release := make(chan struct{})
	tasks := make([]Task[int, int], 6)
	for i := range tasks {
		tasks[i] = Task[int, int]{Name: string(rune('a' + i)), Run: func(context.Context, int) (int, error) {
			n := active.Add(1)
			for {
				p := peak.Load()
				if n <= p || peak.CompareAndSwap(p, n) {
					break
				}
			}
			<-release
			active.Add(-1)
			return 0, nil
		}}
	}
	done := make(chan error)
	go func() { _, err := Parallel(context.Background(), 0, 0, tasks...); done <- err }()
	deadline := time.After(2 * time.Second)
	for active.Load() < DefaultConcurrency {
		select {
		case <-deadline:
			t.Fatal("default concurrency not reached")
		case <-time.After(time.Millisecond):
		}
	}
	time.Sleep(20 * time.Millisecond)
	close(release)
	if err := <-done; err != nil || peak.Load() != DefaultConcurrency {
		t.Fatalf("peak %d, %v", peak.Load(), err)
	}
}

func TestParallelFailFastCancelsSiblingsAndSkipsQueue(t *testing.T) {
	cause := errors.New("policy unavailable")
	var calls []string
	var mu sync.Mutex
	record := func(s string) { mu.Lock(); calls = append(calls, s); mu.Unlock() }
	started := make(chan struct{})
	group, err := NewParallel(2,
		Task[int, int]{Name: "slow", Run: func(ctx context.Context, _ int) (int, error) {
			close(started)
			<-ctx.Done()
			time.Sleep(5 * time.Millisecond)
			record("cleaned")
			return 0, errors.New("secondary error")
		}},
		Task[int, int]{Name: "failed", Run: func(context.Context, int) (int, error) {
			<-started
			return 0, cause
		}},
		Task[int, int]{Name: "waiting", Run: func(context.Context, int) (int, error) {
			record("queued")
			return 0, nil
		}},
	)
	if err != nil {
		t.Fatal(err)
	}
	got, err := group.Run(context.Background(), 0)
	var task *TaskError
	if got != nil || !errors.As(err, &task) || task.Task != "failed" || !errors.Is(err, cause) || strings.Contains(err.Error(), "policy") {
		t.Fatalf("bad error %v", err)
	}
	if !reflect.DeepEqual(calls, []string{"cleaned"}) {
		t.Fatalf("cleanup not awaited or queued task ran: %v", calls)
	}
}

func TestParallelCallerCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	group, err := NewParallel(4,
		Task[int, int]{Name: "read", Run: func(c context.Context, n int) (int, error) {
			if n == 1 {
				cancel()
			}
			if err := c.Err(); err != nil {
				return 0, err
			}
			return n, nil
		}},
		Task[int, int]{Name: "other", Run: func(c context.Context, n int) (int, error) {
			if n == 1 {
				<-c.Done()
			}
			return n * 10, nil
		}},
	)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := group.Run(ctx, 1); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected cancellation, got %v", err)
	}
	var task *TaskError
	if _, err := group.Run(ctx, 2); errors.As(err, &task) || !errors.Is(err, context.Canceled) {
		t.Fatalf("pre-cancelled run should fail with ctx error, got %v", err)
	}
	// The group stores no run state.
	got, err := group.Run(context.Background(), 2)
	if err != nil || !reflect.DeepEqual(got, map[string]int{"read": 2, "other": 20}) {
		t.Fatalf("independent run got %v, %v", got, err)
	}
}

func TestParallelValidation(t *testing.T) {
	fn := func(context.Context, int) (int, error) { t.Fatal("validation ran a task"); return 0, nil }
	ok := Task[int, int]{Name: "a", Run: fn}
	for _, concurrency := range []int{-1, -10} {
		if _, err := NewParallel(concurrency, ok); err == nil {
			t.Error("accepted negative concurrency")
		}
	}
	for _, tasks := range [][]Task[int, int]{nil, {ok, ok}, {{Name: " ", Run: fn}}, {{Name: "missing"}}} {
		if _, err := NewParallel(1, tasks...); err == nil {
			t.Error("accepted invalid tasks")
		}
		if _, err := Parallel(context.Background(), 0, 1, tasks...); err == nil {
			t.Error("Parallel accepted invalid tasks")
		}
	}
	var nilGroup *ParallelGroup[int, int]
	if _, err := nilGroup.Run(context.Background(), 0); err == nil {
		t.Error("nil group ran")
	}
}

func TestParallelStepInWorkflow(t *testing.T) {
	type state struct {
		Units   int
		InStock bool
		Days    int
		Result  string
	}
	group, err := NewParallel(2,
		Task[state, int]{Name: "stock", Run: func(_ context.Context, s state) (int, error) { return 2, nil }},
		Task[state, int]{Name: "days", Run: func(context.Context, state) (int, error) { return 3, nil }},
	)
	if err != nil {
		t.Fatal(err)
	}
	flow, err := NewWorkflow(
		ParallelStep("lookup", group, func(s state, r map[string]int) (state, error) {
			s.InStock, s.Days = s.Units <= r["stock"], r["days"]
			return s, nil
		}),
		Step[state]{
			Name: "respond",
			When: func(s state) bool { return s.InStock },
			Run: func(_ context.Context, s state) (state, error) {
				s.Result = "deliver in " + string(rune('0'+s.Days)) + " days"
				return s, nil
			},
			Otherwise: func(_ context.Context, s state) (state, error) { s.Result = "check_restock"; return s, nil },
		},
	)
	if err != nil {
		t.Fatal(err)
	}
	for units, want := range map[int]string{1: "deliver in 3 days", 3: "check_restock"} {
		got, err := flow.Run(context.Background(), state{Units: units})
		if err != nil || got.Result != want {
			t.Fatalf("units %d: got %+v, %v", units, got, err)
		}
	}

	cause := errors.New("private")
	failing, _ := NewParallel(1, Task[state, int]{Name: "stock", Run: func(context.Context, state) (int, error) { return 0, cause }})
	flow, _ = NewWorkflow(ParallelStep("lookup", failing, func(s state, _ map[string]int) (state, error) { return s, nil }))
	_, err = flow.Run(context.Background(), state{})
	var step *StepError
	var task *TaskError
	if !errors.As(err, &step) || step.Step != "lookup" || !errors.As(err, &task) || task.Task != "stock" || !errors.Is(err, cause) {
		t.Fatalf("bad nested error %v", err)
	}
	if _, err := NewWorkflow(ParallelStep[state, int]("lookup", nil, nil)); err == nil {
		t.Fatal("accepted parallel step without group")
	}
}
