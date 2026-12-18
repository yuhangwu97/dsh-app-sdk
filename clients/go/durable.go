package dshapp

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"reflect"
	"regexp"
	"slices"
	"sync"
	"unicode/utf8"
)

const (
	maxDurableNodes       = 32
	maxDurableStateBytes  = 65_536
	maxDurableRecordBytes = 3_000_000
	maxDurableIDLength    = 256
)

var (
	durableStepNamePattern = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_-]{0,63}$`)
	sha256HexPattern       = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// CheckpointStore persists opaque durable workflow records using optimistic
// compare-and-swap semantics.
type CheckpointStore interface {
	// Read returns (raw, true, nil) if key exists, or ("", false, nil) if absent.
	Read(ctx context.Context, key string) (string, bool, error)
	// CompareAndSwap atomically replaces key with next iff its current value
	// equals expected (nil expected means the key must not currently exist).
	CompareAndSwap(ctx context.Context, key string, expected *string, next string) (bool, error)
}

// TenantScopedCheckpointStore is optionally implemented by a CheckpointStore
// pinned to a single tenant.
type TenantScopedCheckpointStore interface {
	CheckpointStore
	Tenant() string
}

// MemoryCheckpointStore is a thread-safe in-memory CheckpointStore using CAS.
type MemoryCheckpointStore struct {
	mu     sync.RWMutex
	tenant string
	rows   map[string]string
}

// NewMemoryCheckpointStore creates a thread-safe MemoryCheckpointStore.
// Pass an optional tenant ID to enforce single-tenant isolation at the store layer.
func NewMemoryCheckpointStore(tenant ...string) *MemoryCheckpointStore {
	t := ""
	if len(tenant) > 0 {
		t = tenant[0]
	}
	return &MemoryCheckpointStore{
		tenant: t,
		rows:   make(map[string]string),
	}
}

// Tenant returns the bound tenant ID, or "" if multi-tenant.
func (s *MemoryCheckpointStore) Tenant() string { return s.tenant }

// Read returns the stored JSON record for key, if present.
func (s *MemoryCheckpointStore) Read(ctx context.Context, key string) (string, bool, error) {
	if err := checkContextAborted(ctx); err != nil {
		return "", false, err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	val, ok := s.rows[key]
	return val, ok, nil
}

// CompareAndSwap atomically updates key if its current value matches expected.
func (s *MemoryCheckpointStore) CompareAndSwap(ctx context.Context, key string, expected *string, next string) (bool, error) {
	if err := checkContextAborted(ctx); err != nil {
		return false, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	cur, exists := s.rows[key]
	if expected == nil {
		if exists {
			return false, nil
		}
	} else {
		if !exists || cur != *expected {
			return false, nil
		}
	}
	s.rows[key] = next
	return true, nil
}

// DurableScope identifies one workflow run and its owner.
type DurableScope struct {
	Name    string    `json:"name"`
	Version string    `json:"version"`
	RunID   string    `json:"runId"`
	Owner   Principal `json:"owner"`
}

// DurableAccess is passed to DurableOptions.Authorize for every workflow action.
type DurableAccess struct {
	DurableScope
	Action string `json:"action"` // "start", "status", "result", "review", "resume", "retry", "execute", "reconcile"
	Step   string `json:"step,omitempty"`
}

// DurableOptions configures a DurableWorkflow.
type DurableOptions struct {
	Name      string
	Version   string
	Store     CheckpointStore
	Authorize func(ctx context.Context, access DurableAccess) (bool, error)
}

// DurableContext carries execution metadata and deterministic idempotency keys
// into durable step and receipt-reading callbacks.
type DurableContext struct {
	DurableScope
	Principal      Principal
	Step           string
	Attempt        int
	IdempotencyKey string
	CheckAccess    CheckAccessFunc
}

// DurableReview carries a reviewer's approve/reject decision for a pending gate.
type DurableReview struct {
	Step     string    `json:"step"`
	Reviewer Principal `json:"reviewer"`
	Decision string    `json:"decision"` // "approve" or "reject"
}

// DurableReviewAccess is passed to an approval gate's authorization callback
// during Review and on historical approval rechecks during Resume/Status/etc.
type DurableReviewAccess struct {
	DurableScope
	Step     string    `json:"step"`
	Reviewer Principal `json:"reviewer"`
	Decision string    `json:"decision"`
}

// DurableProgress summarizes the current checkpoint cursor of a durable run.
type DurableProgress struct {
	Step      string `json:"step"`
	Attempt   int    `json:"attempt"`
	Status    string `json:"status"` // "ready", "pending", "running", "failed", "rejected", "completed"
	Retryable bool   `json:"retryable,omitempty"`
}

// DurableAttempt identifies a specific failed or running step attempt for Retry or Reconcile.
type DurableAttempt struct {
	Step    string `json:"step"`
	Attempt int    `json:"attempt"`
}

// DurableReceipt is returned by DurableStepOptions.ReadReceipt during Reconcile.
type DurableReceipt struct {
	Status string `json:"status"` // "completed" or "failed"
	Output any    `json:"output,omitempty"`
}

// DurableStepFunc executes one durable workflow step.
type DurableStepFunc func(ctx context.Context, value any, dc DurableContext) (any, error)

// DurableApprovalFunc authorizes an approval decision against the reviewed state snapshot.
type DurableApprovalFunc func(ctx context.Context, value any, review DurableReviewAccess) (bool, error)

// DurableStepOptions controls idempotency and error reconciliation for a durable step.
type DurableStepOptions struct {
	Idempotent bool
	// ReconcileOnError keeps a failed step in "running" state until resolved
	// explicitly through Reconcile using ReadReceipt. Requires ReadReceipt != nil.
	ReconcileOnError bool
	// ReadReceipt reads authoritative downstream state for an uncertain running
	// step. Return (nil, nil) while the outcome is still uncertain.
	ReadReceipt func(ctx context.Context, dc DurableContext) (*DurableReceipt, error)
}

type durableNode struct {
	name             string
	kind             string // "step" or "approval"
	idempotent       bool
	reconcileOnError bool
	readReceipt      func(ctx context.Context, dc DurableContext) (*DurableReceipt, error)
	run              DurableStepFunc
	allow            DurableApprovalFunc
}

type durableStoredReview struct {
	Step     string    `json:"step"`
	Reviewer Principal `json:"reviewer"`
	Decision string    `json:"decision"`
	State    any       `json:"state"`
}

type durableRow struct {
	Name    string                `json:"name"`
	Version string                `json:"version"`
	RunID   string                `json:"runId"`
	Owner   Principal             `json:"owner"`
	Plan    string                `json:"plan"`
	Index   int                   `json:"index"`
	Attempt int                   `json:"attempt"`
	Status  string                `json:"status"`
	State   any                   `json:"state"`
	Reviews []durableStoredReview `json:"reviews"`
}

type durableSaved struct {
	raw string
	row durableRow
}

// DurableWorkflow is an immutable, linear, checkpointed workflow supporting
// human/policy approval gates, CAS state persistence, deterministic
// idempotency keys, receipt reconciliation, and historical approval rechecks.
type DurableWorkflow struct {
	name      string
	version   string
	store     CheckpointStore
	authorize func(ctx context.Context, access DurableAccess) (bool, error)
	nodes     []durableNode
	plan      string
	buildErr  error
}

// NewDurableWorkflow validates DurableOptions and returns an empty workflow builder.
// Append steps and approvals with .Step(...) and .Approval(...). The final node
// must be a Step.
func NewDurableWorkflow(opts DurableOptions) (*DurableWorkflow, error) {
	if !validDurableID(opts.Name) || !validDurableID(opts.Version) || opts.Store == nil || opts.Authorize == nil {
		return nil, invalidDurableErr()
	}
	return &DurableWorkflow{
		name:      opts.Name,
		version:   opts.Version,
		store:     opts.Store,
		authorize: opts.Authorize,
		plan:      computeDurablePlan(nil),
	}, nil
}

// Err returns any validation error encountered while chaining .Step or .Approval.
func (w *DurableWorkflow) Err() error {
	if w == nil {
		return invalidDurableErr()
	}
	return w.buildErr
}

// Plan returns the SHA-256 hex digest binding this workflow definition to its checkpoints.
func (w *DurableWorkflow) Plan() string {
	if w == nil {
		return ""
	}
	return w.plan
}

// Step returns a new DurableWorkflow with a named execution step appended.
func (w *DurableWorkflow) Step(name string, fn DurableStepFunc, opts ...DurableStepOptions) *DurableWorkflow {
	if w == nil {
		return &DurableWorkflow{buildErr: invalidDurableErr()}
	}
	if w.buildErr != nil {
		return w
	}
	if len(opts) > 1 {
		return w.withBuildErr(invalidDurableErr())
	}
	var opt DurableStepOptions
	if len(opts) == 1 {
		opt = opts[0]
	}
	if fn == nil || (opt.ReconcileOnError && opt.ReadReceipt == nil) {
		return w.withBuildErr(invalidDurableErr())
	}
	return w.appendNode(durableNode{
		name:             name,
		kind:             "step",
		idempotent:       opt.Idempotent,
		reconcileOnError: opt.ReconcileOnError,
		readReceipt:      opt.ReadReceipt,
		run:              fn,
	})
}

// Approval returns a new DurableWorkflow with a named approval gate appended.
func (w *DurableWorkflow) Approval(name string, allow DurableApprovalFunc) *DurableWorkflow {
	if w == nil {
		return &DurableWorkflow{buildErr: invalidDurableErr()}
	}
	if w.buildErr != nil {
		return w
	}
	if allow == nil {
		return w.withBuildErr(invalidDurableErr())
	}
	return w.appendNode(durableNode{
		name:  name,
		kind:  "approval",
		allow: allow,
	})
}

func (w *DurableWorkflow) withBuildErr(err error) *DurableWorkflow {
	cp := *w
	cp.buildErr = err
	return &cp
}

func (w *DurableWorkflow) appendNode(node durableNode) *DurableWorkflow {
	if !durableStepNamePattern.MatchString(node.name) || len(w.nodes) >= maxDurableNodes {
		return w.withBuildErr(invalidDurableErr())
	}
	for _, existing := range w.nodes {
		if existing.name == node.name {
			return w.withBuildErr(invalidDurableErr())
		}
	}
	nextNodes := make([]durableNode, len(w.nodes)+1)
	copy(nextNodes, w.nodes)
	nextNodes[len(w.nodes)] = node
	return &DurableWorkflow{
		name:      w.name,
		version:   w.version,
		store:     w.store,
		authorize: w.authorize,
		nodes:     nextNodes,
		plan:      computeDurablePlan(nextNodes),
	}
}

// Start creates a new durable run checkpoint and advances through ready steps
// until hitting an approval gate, failure, reconciliation hold, or completion.
func (w *DurableWorkflow) Start(ctx context.Context, runID string, input any, owner Principal) (DurableProgress, error) {
	run, err := w.open(ctx, runID, owner, "start", "")
	if err != nil {
		return DurableProgress{}, err
	}
	state, err := durableSnapshot(input)
	if err != nil {
		return DurableProgress{}, err
	}
	row := run.nextRow(0, state, []durableStoredReview{})
	if err := run.check("start", w.nodes[0].name); err != nil {
		return DurableProgress{}, err
	}
	saved, err := run.save(nil, row, false)
	if err != nil {
		return DurableProgress{}, err
	}
	return run.advance(saved)
}

// Status loads the checkpoint (verifying access and historical approvals) and
// returns its current progress.
func (w *DurableWorkflow) Status(ctx context.Context, runID string, owner Principal) (DurableProgress, error) {
	run, err := w.open(ctx, runID, owner, "status", "")
	if err != nil {
		return DurableProgress{}, err
	}
	saved, err := run.load()
	if err != nil {
		return DurableProgress{}, err
	}
	return run.progress(saved.row), nil
}

// Result loads a completed run (verifying access and historical approvals) and
// returns a deep JSON snapshot of its final output state.
func (w *DurableWorkflow) Result(ctx context.Context, runID string, owner Principal) (any, error) {
	run, err := w.open(ctx, runID, owner, "result", "")
	if err != nil {
		return nil, err
	}
	saved, err := run.load()
	if err != nil {
		return nil, err
	}
	if saved.row.Status != "completed" {
		return nil, invalidDurableErr()
	}
	return durableSnapshot(saved.row.State)
}

// Resume loads a checkpoint (rechecking all historical approvals against their
// original reviewed state snapshots) and advances if the current step is ready.
func (w *DurableWorkflow) Resume(ctx context.Context, runID string, owner Principal) (DurableProgress, error) {
	run, err := w.open(ctx, runID, owner, "resume", "")
	if err != nil {
		return DurableProgress{}, err
	}
	saved, err := run.load()
	if err != nil {
		return DurableProgress{}, err
	}
	return run.advance(saved)
}

// Review records an approve or reject decision for the current pending approval
// gate and advances if approved.
func (w *DurableWorkflow) Review(ctx context.Context, runID string, owner Principal, review DurableReview) (DurableProgress, error) {
	if !durableStepNamePattern.MatchString(review.Step) ||
		(review.Decision != "approve" && review.Decision != "reject") {
		return DurableProgress{}, invalidDurableErr()
	}
	reviewer, err := ValidatePrincipal(review.Reviewer)
	if err != nil {
		return DurableProgress{}, err
	}
	if !validDurableID(reviewer.Tenant) || !validDurableID(reviewer.User) {
		return DurableProgress{}, invalidDurableErr()
	}

	run, err := w.open(ctx, runID, owner, "review", review.Step)
	if err != nil {
		return DurableProgress{}, err
	}
	if reviewer.Tenant != run.scope.Owner.Tenant {
		return DurableProgress{}, &AppError{Code: ErrDenied}
	}
	saved, err := run.load()
	if err != nil {
		return DurableProgress{}, err
	}
	row := saved.row
	if row.Status != "pending" || review.Step != w.nodes[row.Index].name {
		return DurableProgress{}, invalidDurableErr()
	}
	stateCopy, err := durableSnapshot(row.State)
	if err != nil {
		return DurableProgress{}, err
	}
	reviews := make([]durableStoredReview, len(row.Reviews)+1)
	copy(reviews, row.Reviews)
	reviews[len(row.Reviews)] = durableStoredReview{
		Step:     review.Step,
		Reviewer: reviewer,
		Decision: review.Decision,
		State:    stateCopy,
	}
	var updated durableRow
	if review.Decision == "reject" {
		updated = row
		updated.Status = "rejected"
		updated.Reviews = reviews
	} else {
		updated = run.nextRow(row.Index+1, stateCopy, reviews)
	}
	if err := run.access(updated, "review"); err != nil {
		return DurableProgress{}, err
	}
	nextSaved, err := run.save(&saved.raw, updated, false)
	if err != nil {
		return DurableProgress{}, err
	}
	return run.advance(nextSaved)
}

// Retry re-runs a failed, explicitly idempotent step attempt.
func (w *DurableWorkflow) Retry(ctx context.Context, runID string, owner Principal, failed DurableAttempt) (DurableProgress, error) {
	if !durableStepNamePattern.MatchString(failed.Step) || failed.Attempt < 1 {
		return DurableProgress{}, invalidDurableErr()
	}
	run, err := w.open(ctx, runID, owner, "retry", failed.Step)
	if err != nil {
		return DurableProgress{}, err
	}
	saved, err := run.load()
	if err != nil {
		return DurableProgress{}, err
	}
	row := saved.row
	node := w.nodes[row.Index]
	if row.Status != "failed" || node.kind != "step" || !node.idempotent ||
		failed.Step != node.name || failed.Attempt != row.Attempt {
		return DurableProgress{}, invalidDurableErr()
	}
	row.Status = "ready"
	return run.advance(durableSaved{raw: saved.raw, row: row})
}

// Reconcile queries a running step's ReadReceipt callback to resolve an
// uncertain or ReconcileOnError attempt via CAS without dispatching the next step.
func (w *DurableWorkflow) Reconcile(ctx context.Context, runID string, owner Principal, claim DurableAttempt) (DurableProgress, error) {
	if !durableStepNamePattern.MatchString(claim.Step) || claim.Attempt < 1 {
		return DurableProgress{}, invalidDurableErr()
	}
	run, err := w.open(ctx, runID, owner, "reconcile", claim.Step)
	if err != nil {
		return DurableProgress{}, err
	}
	saved, err := run.load()
	if err != nil {
		return DurableProgress{}, err
	}
	row := saved.row
	node := w.nodes[row.Index]
	if row.Status != "running" || node.kind != "step" ||
		node.name != claim.Step || row.Attempt != claim.Attempt {
		return DurableProgress{}, invalidDurableErr()
	}
	if node.readReceipt == nil {
		return DurableProgress{}, &AppError{Code: ErrNotConfigured}
	}

	checkAccess := func(c context.Context) error {
		if err := run.accessWithCtx(c, row, "execute"); err != nil {
			return err
		}
		return run.checkWithCtx(c, "reconcile", "")
	}
	if err := checkAccess(ctx); err != nil {
		return DurableProgress{}, err
	}
	receipt, recErr := node.readReceipt(ctx, run.durableContext(row, checkAccess))
	if recErr != nil {
		if err := checkAccess(ctx); err != nil {
			return DurableProgress{}, err
		}
		return DurableProgress{}, &AppError{Code: ErrRuntimeFailed, Detail: "receipt lookup failed"}
	}
	if err := checkAccess(ctx); err != nil {
		return DurableProgress{}, err
	}
	if receipt == nil {
		return run.progress(row), nil
	}
	var result durableRow
	switch receipt.Status {
	case "completed":
		snap, err := durableSnapshot(receipt.Output)
		if err != nil {
			return DurableProgress{}, err
		}
		result = run.completedRow(row, snap)
	case "failed":
		result = row
		result.Status = "failed"
	default:
		return DurableProgress{}, invalidDurableErr()
	}
	if _, err := run.save(&saved.raw, result, false); err != nil {
		return DurableProgress{}, err
	}
	if err := run.access(result, "reconcile"); err != nil {
		return DurableProgress{}, err
	}
	return run.progress(result), nil
}

type durableRun struct {
	wf     *DurableWorkflow
	ctx    context.Context
	scope  DurableScope
	key    string
	action string
	target string
}

func (w *DurableWorkflow) open(ctx context.Context, runID string, who Principal, action, target string) (*durableRun, error) {
	if w == nil {
		return nil, invalidDurableErr()
	}
	if w.buildErr != nil {
		return nil, w.buildErr
	}
	if err := checkContextAborted(ctx); err != nil {
		return nil, err
	}
	owner, err := ValidatePrincipal(who)
	if err != nil {
		return nil, err
	}
	if ts, ok := w.store.(TenantScopedCheckpointStore); ok && ts.Tenant() != "" && ts.Tenant() != owner.Tenant {
		return nil, &AppError{Code: ErrDenied}
	}
	if !validDurableID(owner.Tenant) || !validDurableID(owner.User) ||
		!validDurableID(runID) || len(w.nodes) == 0 || w.nodes[len(w.nodes)-1].kind != "step" {
		return nil, invalidDurableErr()
	}
	scope := DurableScope{
		Name:    w.name,
		Version: w.version,
		RunID:   runID,
		Owner:   owner,
	}
	key := "durable.v1." + durableHash([]any{owner.Tenant, w.name, runID})
	return &durableRun{
		wf:     w,
		ctx:    ctx,
		scope:  scope,
		key:    key,
		action: action,
		target: target,
	}, nil
}

func (r *durableRun) check(operation, current string) error {
	return r.checkWithCtx(r.ctx, operation, current)
}

func (r *durableRun) checkWithCtx(ctx context.Context, operation, current string) error {
	step := current
	if operation == r.action && r.target != "" {
		step = r.target
	}
	if err := checkContextAborted(ctx); err != nil {
		return err
	}
	allowed, err := r.wf.authorize(ctx, DurableAccess{
		DurableScope: r.scope,
		Action:       operation,
		Step:         step,
	})
	if err != nil {
		if ctx.Err() != nil {
			return &AppError{Code: ErrAborted}
		}
		return &AppError{Code: ErrDenied}
	}
	if !allowed {
		return &AppError{Code: ErrDenied}
	}
	return checkContextAborted(ctx)
}

func (r *durableRun) access(row durableRow, operation string) error {
	return r.accessWithCtx(r.ctx, row, operation)
}

func (r *durableRun) accessWithCtx(ctx context.Context, row durableRow, operation string) error {
	step := r.wf.nodes[row.Index].name
	if err := r.checkWithCtx(ctx, operation, step); err != nil {
		return err
	}
	// Recheck all historical approval decisions against their original reviewed snapshots.
	for _, rev := range row.Reviews {
		var gate *durableNode
		for i := range r.wf.nodes {
			if r.wf.nodes[i].name == rev.Step {
				gate = &r.wf.nodes[i]
				break
			}
		}
		if gate == nil || gate.kind != "approval" {
			return &AppError{Code: ErrDenied}
		}
		reviewer, err := ValidatePrincipal(rev.Reviewer)
		if err != nil {
			return &AppError{Code: ErrDenied}
		}
		snap, err := durableSnapshot(rev.State)
		if err != nil {
			return &AppError{Code: ErrDenied}
		}
		ok, err := gate.allow(ctx, snap, DurableReviewAccess{
			DurableScope: r.scope,
			Step:         gate.name,
			Reviewer:     reviewer,
			Decision:     rev.Decision,
		})
		if err != nil || !ok {
			if ctx.Err() != nil {
				return &AppError{Code: ErrAborted}
			}
			return &AppError{Code: ErrDenied}
		}
	}
	if len(row.Reviews) > 0 {
		if err := r.checkWithCtx(ctx, operation, step); err != nil {
			return err
		}
	}
	return nil
}

func (r *durableRun) load() (durableSaved, error) {
	if err := r.check(r.action, ""); err != nil {
		return durableSaved{}, err
	}
	raw, exists, err := r.wf.store.Read(r.ctx, r.key)
	if err != nil {
		if r.ctx.Err() != nil {
			return durableSaved{}, &AppError{Code: ErrAborted}
		}
		return durableSaved{}, &AppError{Code: ErrRuntimeFailed, Detail: "checkpoint store read failed"}
	}
	if !exists {
		return durableSaved{}, &AppError{Code: ErrDenied}
	}
	row, err := decodeDurableRow(raw)
	if err != nil {
		return durableSaved{}, err
	}
	if row.Name != r.wf.name ||
		row.Version != r.wf.version ||
		row.RunID != r.scope.RunID ||
		row.Plan != r.wf.plan ||
		row.Owner.Tenant != r.scope.Owner.Tenant ||
		row.Owner.User != r.scope.Owner.User {
		return durableSaved{}, &AppError{Code: ErrDenied}
	}
	if err := validateDurableCursor(row, r.wf.nodes); err != nil {
		return durableSaved{}, err
	}
	if err := r.access(row, r.action); err != nil {
		return durableSaved{}, err
	}
	return durableSaved{raw: raw, row: row}, nil
}

func (r *durableRun) save(expected *string, row durableRow, finalizing bool) (durableSaved, error) {
	rawBytes, err := json.Marshal(row)
	if err != nil || len(rawBytes) > maxDurableRecordBytes {
		return durableSaved{}, &AppError{Code: ErrRuntimeFailed, Detail: "durable serialization failed"}
	}
	if err := checkContextAborted(r.ctx); err != nil {
		return durableSaved{}, err
	}
	raw := string(rawBytes)
	swapped, err := r.wf.store.CompareAndSwap(r.ctx, r.key, expected, raw)
	if err != nil {
		if r.ctx.Err() != nil {
			return durableSaved{}, &AppError{Code: ErrAborted}
		}
		return durableSaved{}, &AppError{Code: ErrRuntimeFailed, Detail: "checkpoint store write failed"}
	}
	if !swapped {
		if finalizing {
			return durableSaved{}, &AppError{Code: ErrRuntimeFailed, Detail: "durable finalization conflict"}
		}
		return durableSaved{}, invalidDurableErr()
	}
	return durableSaved{raw: raw, row: row}, nil
}

func (r *durableRun) progress(row durableRow) DurableProgress {
	node := r.wf.nodes[row.Index]
	p := DurableProgress{
		Step:    node.name,
		Attempt: row.Attempt,
		Status:  row.Status,
	}
	if row.Status == "failed" {
		p.Retryable = node.kind == "step" && node.idempotent
	}
	return p
}

func (r *durableRun) nextRow(index int, state any, reviews []durableStoredReview) durableRow {
	status := "ready"
	if r.wf.nodes[index].kind == "approval" {
		status = "pending"
	}
	if reviews == nil {
		reviews = []durableStoredReview{}
	}
	return durableRow{
		Name:    r.scope.Name,
		Version: r.scope.Version,
		RunID:   r.scope.RunID,
		Owner:   r.scope.Owner,
		Plan:    r.wf.plan,
		Index:   index,
		Attempt: 0,
		Status:  status,
		State:   state,
		Reviews: reviews,
	}
}

func (r *durableRun) completedRow(row durableRow, state any) durableRow {
	if row.Index+1 == len(r.wf.nodes) {
		row.Status = "completed"
		row.State = state
		return row
	}
	return r.nextRow(row.Index+1, state, row.Reviews)
}

func (r *durableRun) durableContext(claim durableRow, checkAccess CheckAccessFunc) DurableContext {
	step := r.wf.nodes[claim.Index].name
	return DurableContext{
		DurableScope: r.scope,
		Principal:    r.scope.Owner,
		Step:         step,
		Attempt:      claim.Attempt,
		CheckAccess:  checkAccess,
		IdempotencyKey: durableHash([]any{
			r.scope.Owner.Tenant,
			r.scope.Name,
			r.scope.Version,
			r.scope.RunID,
			r.scope.Owner.User,
			step,
		}),
	}
}

func (r *durableRun) advance(saved durableSaved) (DurableProgress, error) {
	for saved.row.Status == "ready" {
		row := saved.row
		node := r.wf.nodes[row.Index]
		if node.kind != "step" {
			return DurableProgress{}, invalidDurableErr()
		}
		attempt := row.Attempt + 1
		if attempt < 1 {
			return DurableProgress{}, invalidDurableErr()
		}
		checkAccess := func(c context.Context) error {
			return r.accessWithCtx(c, row, "execute")
		}
		if err := checkAccess(r.ctx); err != nil {
			return DurableProgress{}, err
		}
		runningRow := row
		runningRow.Status = "running"
		runningRow.Attempt = attempt
		claim, err := r.save(&saved.raw, runningRow, false)
		if err != nil {
			return DurableProgress{}, err
		}
		if err := checkAccess(r.ctx); err != nil {
			return DurableProgress{}, err
		}

		inputSnap, err := durableSnapshot(row.State)
		if err != nil {
			return DurableProgress{}, err
		}
		outVal, stepErr := node.run(r.ctx, inputSnap, r.durableContext(claim.row, checkAccess))
		var result durableRow
		failed := false
		if stepErr != nil {
			failed = true
		} else {
			outSnap, snapErr := durableSnapshot(outVal)
			if snapErr != nil {
				failed = true
			} else {
				result = r.completedRow(claim.row, outSnap)
			}
		}

		if failed {
			if node.reconcileOnError {
				if err := checkAccess(r.ctx); err != nil {
					return DurableProgress{}, err
				}
				saved = claim
				break
			}
			result = claim.row
			result.Status = "failed"
		}

		if err := checkAccess(r.ctx); err != nil {
			return DurableProgress{}, err
		}
		saved, err = r.save(&claim.raw, result, true)
		if err != nil {
			return DurableProgress{}, err
		}
	}
	if err := r.access(saved.row, r.action); err != nil {
		return DurableProgress{}, err
	}
	return r.progress(saved.row), nil
}

func computeDurablePlan(nodes []durableNode) string {
	parts := make([]any, len(nodes))
	for i, n := range nodes {
		if n.kind == "step" && n.reconcileOnError {
			parts[i] = []any{n.name, n.kind, n.idempotent, "reconcileOnError"}
		} else {
			parts[i] = []any{n.name, n.kind, n.kind == "step" && n.idempotent}
		}
	}
	return durableHash(parts)
}

func durableHash(parts []any) string {
	data, _ := json.Marshal(parts)
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func validDurableID(s string) bool {
	return validText(s) && utf8.RuneCountInString(s) <= maxDurableIDLength
}

func invalidDurableErr() *AppError {
	return &AppError{Code: ErrInvalidInput, Detail: "invalid durable workflow or transition"}
}

func durableSnapshot(data any) (any, error) {
	raw, err := json.Marshal(data)
	if err != nil || len(raw) > maxDurableStateBytes || !utf8.Valid(raw) {
		return nil, invalidDurableErr()
	}
	var copyVal any
	if err := json.Unmarshal(raw, &copyVal); err != nil {
		return nil, invalidDurableErr()
	}
	return copyVal, nil
}

func decodeDurableRow(raw string) (durableRow, error) {
	if len(raw) > maxDurableRecordBytes || !utf8.ValidString(raw) {
		return durableRow{}, &AppError{Code: ErrRuntimeFailed, Detail: "invalid durable record"}
	}
	var row durableRow
	if err := json.Unmarshal([]byte(raw), &row); err != nil {
		return durableRow{}, &AppError{Code: ErrRuntimeFailed, Detail: "invalid durable record"}
	}
	if !validDurableID(row.Name) ||
		!validDurableID(row.Version) ||
		!validDurableID(row.RunID) ||
		!validDurableID(row.Owner.Tenant) ||
		!validDurableID(row.Owner.User) ||
		!sha256HexPattern.MatchString(row.Plan) ||
		row.Index < 0 ||
		row.Attempt < 0 ||
		len(row.Reviews) > maxDurableNodes ||
		!slices.Contains([]string{"ready", "pending", "running", "failed", "rejected", "completed"}, row.Status) {
		return durableRow{}, &AppError{Code: ErrRuntimeFailed, Detail: "invalid durable record"}
	}
	if _, err := durableSnapshot(row.State); err != nil {
		return durableRow{}, &AppError{Code: ErrRuntimeFailed, Detail: "invalid durable record"}
	}
	for _, rev := range row.Reviews {
		if !durableStepNamePattern.MatchString(rev.Step) ||
			!validDurableID(rev.Reviewer.Tenant) ||
			!validDurableID(rev.Reviewer.User) ||
			(rev.Decision != "approve" && rev.Decision != "reject") {
			return durableRow{}, &AppError{Code: ErrRuntimeFailed, Detail: "invalid durable record"}
		}
		if _, err := durableSnapshot(rev.State); err != nil {
			return durableRow{}, &AppError{Code: ErrRuntimeFailed, Detail: "invalid durable record"}
		}
	}
	return row, nil
}

func validateDurableCursor(row durableRow, nodes []durableNode) error {
	if row.Index < 0 || row.Index >= len(nodes) {
		return &AppError{Code: ErrRuntimeFailed, Detail: "invalid durable cursor"}
	}
	current := nodes[row.Index]
	isGateStatus := row.Status == "pending" || row.Status == "rejected"
	started := row.Status != "ready" && !isGateStatus

	gateLimit := row.Index
	if row.Status == "rejected" {
		gateLimit++
	}
	var gates []durableNode
	for i := 0; i < gateLimit && i < len(nodes); i++ {
		if nodes[i].kind == "approval" {
			gates = append(gates, nodes[i])
		}
	}

	if isGateStatus != (current.kind == "approval") ||
		started != (row.Attempt > 0) ||
		(current.kind == "step" && row.Attempt > 1 && !current.idempotent) ||
		(row.Status == "completed" && row.Index != len(nodes)-1) ||
		len(gates) != len(row.Reviews) {
		return &AppError{Code: ErrRuntimeFailed, Detail: "invalid durable cursor"}
	}
	for i, rev := range row.Reviews {
		expectedDecision := "approve"
		if row.Status == "rejected" && i == len(gates)-1 {
			expectedDecision = "reject"
		}
		if rev.Step != gates[i].name ||
			rev.Reviewer.Tenant != row.Owner.Tenant ||
			rev.Decision != expectedDecision {
			return &AppError{Code: ErrRuntimeFailed, Detail: "invalid durable cursor"}
		}
	}
	// Until the next successful step completes, state must match the most recent approval snapshot.
	if row.Status != "completed" && row.Index > 0 && nodes[row.Index-1].kind == "approval" {
		if len(row.Reviews) == 0 || !reflect.DeepEqual(row.Reviews[len(row.Reviews)-1].State, row.State) {
			return &AppError{Code: ErrRuntimeFailed, Detail: "invalid durable state"}
		}
	}
	return nil
}
