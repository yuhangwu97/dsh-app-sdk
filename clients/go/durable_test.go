package dshapp_test

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"

	dshapp "github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

func TestDurableWorkflowApprovalResumeAndHistoricalRecheck(t *testing.T) {
	ctx := context.Background()
	store := dshapp.NewMemoryCheckpointStore("acme")
	owner := dshapp.Principal{Tenant: "acme", User: "alice"}
	manager := dshapp.Principal{Tenant: "acme", User: "mgr-1"}
	outsider := dshapp.Principal{Tenant: "other", User: "eve"}

	var managerStillAuthorized atomic.Bool
	managerStillAuthorized.Store(true)
	var recordedKey string

	base, err := dshapp.NewDurableWorkflow(dshapp.DurableOptions{
		Name:    "refund-flow",
		Version: "v1",
		Store:   store,
		Authorize: func(_ context.Context, access dshapp.DurableAccess) (bool, error) {
			return access.Owner.Tenant == "acme", nil
		},
	})
	if err != nil {
		t.Fatalf("NewDurableWorkflow failed: %v", err)
	}

	wf := base.
		Step("prepare", func(_ context.Context, val any, dc dshapp.DurableContext) (any, error) {
			m := val.(map[string]any)
			return map[string]any{"orderId": m["orderId"], "amount": m["amount"], "prepared": true}, nil
		}).
		Approval("manager_gate", func(_ context.Context, val any, rev dshapp.DurableReviewAccess) (bool, error) {
			return managerStillAuthorized.Load() && rev.Reviewer.User == "mgr-1", nil
		}).
		Step("issue_refund", func(_ context.Context, val any, dc dshapp.DurableContext) (any, error) {
			recordedKey = dc.IdempotencyKey
			m := val.(map[string]any)
			return map[string]any{"orderId": m["orderId"], "refunded": true, "key": dc.IdempotencyKey}, nil
		})

	if wf.Err() != nil {
		t.Fatalf("unexpected build error: %v", wf.Err())
	}
	if len(wf.Plan()) != 64 {
		t.Fatalf("expected 64-char SHA-256 plan digest, got %q", wf.Plan())
	}

	// Start runs "prepare" and pauses at "manager_gate".
	prog, err := wf.Start(ctx, "run-1", map[string]any{"orderId": "A41", "amount": 50}, owner)
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	if prog.Status != "pending" || prog.Step != "manager_gate" {
		t.Fatalf("expected pending at manager_gate, got %+v", prog)
	}

	// Cross-tenant reviewer rejected with DENIED.
	if _, err := wf.Review(ctx, "run-1", owner, dshapp.DurableReview{
		Step: "manager_gate", Reviewer: outsider, Decision: "approve",
	}); !dshapp.HasErrorCode(err, dshapp.ErrDenied) {
		t.Fatalf("expected DENIED for cross-tenant reviewer, got %v", err)
	}

	// Approve gate -> advances to issue_refund -> completed.
	prog, err = wf.Review(ctx, "run-1", owner, dshapp.DurableReview{
		Step: "manager_gate", Reviewer: manager, Decision: "approve",
	})
	if err != nil {
		t.Fatalf("Review approve failed: %v", err)
	}
	if prog.Status != "completed" || prog.Step != "issue_refund" || prog.Attempt != 1 {
		t.Fatalf("expected completed at issue_refund, got %+v", prog)
	}
	if len(recordedKey) != 64 {
		t.Fatalf("expected 64-char SHA-256 IdempotencyKey, got %q", recordedKey)
	}

	out, err := wf.Result(ctx, "run-1", owner)
	if err != nil {
		t.Fatalf("Result failed: %v", err)
	}
	outMap := out.(map[string]any)
	if outMap["refunded"] != true || outMap["key"] != recordedKey {
		t.Fatalf("unexpected Result: %+v", outMap)
	}

	// Historical approval recheck: revoking mgr-1 denies subsequent Status/Resume/Result!
	managerStillAuthorized.Store(false)
	if _, err := wf.Resume(ctx, "run-1", owner); !dshapp.HasErrorCode(err, dshapp.ErrDenied) {
		t.Fatalf("expected DENIED when historical approval revoked on Resume, got %v", err)
	}
	if _, err := wf.Result(ctx, "run-1", owner); !dshapp.HasErrorCode(err, dshapp.ErrDenied) {
		t.Fatalf("expected DENIED when historical approval revoked on Result, got %v", err)
	}
	managerStillAuthorized.Store(true)

	// Changed plan digest denies loading existing run!
	changedWf := base.
		Step("prepare", func(_ context.Context, val any, _ dshapp.DurableContext) (any, error) { return val, nil }).
		Step("issue_refund", func(_ context.Context, val any, _ dshapp.DurableContext) (any, error) { return val, nil })
	if _, err := changedWf.Status(ctx, "run-1", owner); !dshapp.HasErrorCode(err, dshapp.ErrDenied) {
		t.Fatalf("expected DENIED on mismatched plan digest, got %v", err)
	}

	// Reject flow.
	_, err = wf.Start(ctx, "run-reject", map[string]any{"orderId": "A42", "amount": 5000}, owner)
	if err != nil {
		t.Fatalf("Start run-reject failed: %v", err)
	}
	rejProg, err := wf.Review(ctx, "run-reject", owner, dshapp.DurableReview{
		Step: "manager_gate", Reviewer: manager, Decision: "reject",
	})
	if err != nil || rejProg.Status != "rejected" {
		t.Fatalf("expected rejected status, got %+v, %v", rejProg, err)
	}
	if _, err := wf.Result(ctx, "run-reject", owner); !dshapp.HasErrorCode(err, dshapp.ErrInvalidInput) {
		t.Fatalf("expected INVALID_INPUT calling Result on rejected run, got %v", err)
	}
}

func TestDurableWorkflowRetryAndReconcileOnError(t *testing.T) {
	ctx := context.Background()
	store := dshapp.NewMemoryCheckpointStore()
	owner := dshapp.Principal{Tenant: "acme", User: "alice"}

	// 1) Idempotent step Retry vs non-idempotent step failure.
	var attempts atomic.Int32
	base, _ := dshapp.NewDurableWorkflow(dshapp.DurableOptions{
		Name:    "retry-demo",
		Version: "v1",
		Store:   store,
		Authorize: func(context.Context, dshapp.DurableAccess) (bool, error) {
			return true, nil
		},
	})
	retryWf := base.Step("flaky", func(_ context.Context, val any, dc dshapp.DurableContext) (any, error) {
		if attempts.Add(1) == 1 {
			return nil, errors.New("transient error")
		}
		return map[string]any{"attempt": dc.Attempt, "ok": true}, nil
	}, dshapp.DurableStepOptions{Idempotent: true})

	prog, err := retryWf.Start(ctx, "r1", map[string]any{"x": 1}, owner)
	if err != nil || prog.Status != "failed" || !prog.Retryable || prog.Attempt != 1 {
		t.Fatalf("expected retryable failed attempt 1, got %+v, %v", prog, err)
	}
	prog, err = retryWf.Retry(ctx, "r1", owner, dshapp.DurableAttempt{Step: "flaky", Attempt: 1})
	if err != nil || prog.Status != "completed" || prog.Attempt != 2 {
		t.Fatalf("expected completed on retry attempt 2, got %+v, %v", prog, err)
	}

	// Non-idempotent step cannot be retried.
	nonIdemWf := base.Step("charge", func(context.Context, any, dshapp.DurableContext) (any, error) {
		return nil, errors.New("network cut")
	})
	prog, err = nonIdemWf.Start(ctx, "r2", map[string]any{}, owner)
	if err != nil || prog.Status != "failed" || prog.Retryable {
		t.Fatalf("expected non-retryable failed, got %+v, %v", prog, err)
	}
	if _, err := nonIdemWf.Retry(ctx, "r2", owner, dshapp.DurableAttempt{Step: "charge", Attempt: 1}); !dshapp.HasErrorCode(err, dshapp.ErrInvalidInput) {
		t.Fatalf("expected INVALID_INPUT retrying non-idempotent step, got %v", err)
	}

	// 2) ReconcileOnError + ReadReceipt + Resume.
	var receiptReady atomic.Bool
	var receiptIdemKey string
	var stepIdemKey string
	recBase, _ := dshapp.NewDurableWorkflow(dshapp.DurableOptions{
		Name:    "reconcile-demo",
		Version: "v1",
		Store:   store,
		Authorize: func(context.Context, dshapp.DurableAccess) (bool, error) {
			return true, nil
		},
	})
	recWf := recBase.
		Step("payout", func(_ context.Context, _ any, dc dshapp.DurableContext) (any, error) {
			stepIdemKey = dc.IdempotencyKey
			return nil, errors.New("timeout after payment sent")
		}, dshapp.DurableStepOptions{
			ReconcileOnError: true,
			ReadReceipt: func(_ context.Context, dc dshapp.DurableContext) (*dshapp.DurableReceipt, error) {
				receiptIdemKey = dc.IdempotencyKey
				if !receiptReady.Load() {
					return nil, nil // Still uncertain!
				}
				return &dshapp.DurableReceipt{
					Status: "completed",
					Output: map[string]any{"payoutId": "po_123"},
				}, nil
			},
		}).
		Step("notify", func(_ context.Context, val any, _ dshapp.DurableContext) (any, error) {
			m := val.(map[string]any)
			return map[string]any{"notified": m["payoutId"]}, nil
		})

	// Start fails payout -> stays "running" due to ReconcileOnError.
	prog, err = recWf.Start(ctx, "rec-1", map[string]any{"amount": 99}, owner)
	if err != nil || prog.Status != "running" || prog.Step != "payout" || prog.Attempt != 1 {
		t.Fatalf("expected running after ReconcileOnError, got %+v, %v", prog, err)
	}

	// First Reconcile returns nil -> stays running.
	prog, err = recWf.Reconcile(ctx, "rec-1", owner, dshapp.DurableAttempt{Step: "payout", Attempt: 1})
	if err != nil || prog.Status != "running" {
		t.Fatalf("expected still running when receipt nil, got %+v, %v", prog, err)
	}
	if receiptIdemKey != stepIdemKey || len(stepIdemKey) != 64 {
		t.Fatalf("expected deterministic IdempotencyKey across step and ReadReceipt")
	}

	// Second Reconcile observes completed receipt -> advances cursor to "notify" (ready) WITHOUT auto-dispatching.
	receiptReady.Store(true)
	prog, err = recWf.Reconcile(ctx, "rec-1", owner, dshapp.DurableAttempt{Step: "payout", Attempt: 1})
	if err != nil || prog.Status != "ready" || prog.Step != "notify" {
		t.Fatalf("expected ready at notify after Reconcile, got %+v, %v", prog, err)
	}

	// Resume dispatches "notify" and completes the workflow.
	prog, err = recWf.Resume(ctx, "rec-1", owner)
	if err != nil || prog.Status != "completed" || prog.Step != "notify" {
		t.Fatalf("expected completed after Resume, got %+v, %v", prog, err)
	}
	res, err := recWf.Result(ctx, "rec-1", owner)
	if err != nil || res.(map[string]any)["notified"] != "po_123" {
		t.Fatalf("unexpected final reconciled result: %+v, %v", res, err)
	}
}

func TestDurableValidationAndConcurrentCAS(t *testing.T) {
	ctx := context.Background()
	store := dshapp.NewMemoryCheckpointStore()
	owner := dshapp.Principal{Tenant: "acme", User: "alice"}

	// Validation: ReconcileOnError without ReadReceipt fails build.
	base, _ := dshapp.NewDurableWorkflow(dshapp.DurableOptions{
		Name: "bad", Version: "v1", Store: store,
		Authorize: func(context.Context, dshapp.DurableAccess) (bool, error) { return true, nil },
	})
	badWf := base.Step("s1", func(context.Context, any, dshapp.DurableContext) (any, error) { return nil, nil },
		dshapp.DurableStepOptions{ReconcileOnError: true})
	if !dshapp.HasErrorCode(badWf.Err(), dshapp.ErrInvalidInput) {
		t.Fatalf("expected INVALID_INPUT for ReconcileOnError without ReadReceipt, got %v", badWf.Err())
	}

	// Concurrent Start on same runId: exactly one winner via CAS!
	wf := base.Step("work", func(_ context.Context, val any, _ dshapp.DurableContext) (any, error) {
		return val, nil
	})
	var wins atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := wf.Start(ctx, "same-run", map[string]any{"v": 1}, owner); err == nil {
				wins.Add(1)
			}
		}()
	}
	wg.Wait()
	if wins.Load() != 1 {
		t.Fatalf("expected exactly 1 CAS winner for Start, got %d", wins.Load())
	}

	// Tampered checkpoint record in store fails with RUNTIME_FAILED.
	tamperStore := dshapp.NewMemoryCheckpointStore()
	tamperBase, _ := dshapp.NewDurableWorkflow(dshapp.DurableOptions{
		Name: "tamper", Version: "v1", Store: tamperStore,
		Authorize: func(context.Context, dshapp.DurableAccess) (bool, error) { return true, nil },
	})
	tamperWf := tamperBase.Step("s1", func(_ context.Context, val any, _ dshapp.DurableContext) (any, error) { return val, nil })
	if _, err := tamperWf.Start(ctx, "t-1", map[string]any{"ok": true}, owner); err != nil {
		t.Fatalf("Start tamper run failed: %v", err)
	}
	// Overwrite every stored record with malformed JSON via custom store wrapper test.
	corruptStore := &corruptCheckpointStore{raw: "{not-valid-json"}
	corruptBase, _ := dshapp.NewDurableWorkflow(dshapp.DurableOptions{
		Name: "tamper", Version: "v1", Store: corruptStore,
		Authorize: func(context.Context, dshapp.DurableAccess) (bool, error) { return true, nil },
	})
	corruptWf := corruptBase.Step("s1", func(_ context.Context, val any, _ dshapp.DurableContext) (any, error) { return val, nil })
	if _, err := corruptWf.Status(ctx, "t-1", owner); !dshapp.HasErrorCode(err, dshapp.ErrRuntimeFailed) {
		t.Fatalf("expected RUNTIME_FAILED on corrupted checkpoint record, got %v", err)
	}
}

type corruptCheckpointStore struct{ raw string }

func (c *corruptCheckpointStore) Read(context.Context, string) (string, bool, error) {
	return c.raw, true, nil
}
func (c *corruptCheckpointStore) CompareAndSwap(context.Context, string, *string, string) (bool, error) {
	return false, nil
}
