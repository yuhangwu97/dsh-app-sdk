package dshapp

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestWorkflowBranchesAndSnapshots(t *testing.T) {
	ctx := context.Background()
	double := func(c context.Context, n int) (int, error) {
		if c != ctx {
			t.Fatal("missing context")
		}
		return n * 2, nil
	}
	steps := []Step[int]{
		{Name: "add", Run: func(_ context.Context, n int) (int, error) { return n + 1, nil }},
		{Name: "branch", When: func(n int) bool { return n > 0 }, Run: double, Otherwise: func(_ context.Context, n int) (int, error) { return -n, nil }},
		{Name: "optional", When: func(n int) bool { return n == 4 }, Run: double},
	}
	flow, err := NewWorkflow(steps...)
	if err != nil {
		t.Fatal(err)
	}
	steps[0].Run = nil
	for in, want := range map[int]int{1: 8, -2: 1, 2: 6} {
		got, err := flow.Run(ctx, in)
		if got != want || err != nil {
			t.Fatalf("got %d, %v", got, err)
		}
	}
}

func TestWorkflowValidation(t *testing.T) {
	fn := func(context.Context, int) (int, error) { t.Fatal("validation ran a step"); return 0, nil }
	step := Step[int]{Name: "a", Run: fn}
	for _, steps := range [][]Step[int]{nil, {step, step}, {{Name: " ", Run: fn}}, {{Name: "missing"}}, {{Name: "bad", Run: fn, Otherwise: fn}}} {
		if _, err := NewWorkflow(steps...); err == nil {
			t.Error("accepted invalid workflow")
		}
	}
}

func TestWorkflowStopsOnErrorAndCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cause := errors.New("private")
	calls := 0
	flow, err := NewWorkflow(
		Step[int]{Name: "publish", Run: func(_ context.Context, n int) (int, error) {
			calls++
			if n == 1 {
				cancel()
				return n, nil
			}
			return n, cause
		}},
		Step[int]{Name: "unused", Run: func(context.Context, int) (int, error) { t.Fatal("unexpected replay or continuation"); return 0, nil }},
	)
	if err != nil {
		t.Fatal(err)
	}
	got, err := flow.Run(ctx, 2)
	var step *StepError
	if got != 0 || !errors.As(err, &step) || step.Step != "publish" || !errors.Is(err, cause) || strings.Contains(err.Error(), "private") {
		t.Fatalf("bad error %v", err)
	}
	for i := 0; i < 2; i++ {
		if _, err = flow.Run(ctx, 1); !errors.Is(err, context.Canceled) {
			t.Fatalf("missed cancellation %v", err)
		}
	}
	if calls != 2 {
		t.Error("step repeated")
	}
}
