package dshapp

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"slices"
	"time"
	"unicode/utf8"
)

const defaultApprovalScope = "agent"

// ToolApproval configures human-in-the-loop approval, separation of duties (SoD),
// and cross-run business-key idempotency / reconciliation for a Tool.
type ToolApproval struct {
	// Required returns true when invoking this tool with args requires approval.
	// When nil on a non-nil ToolApproval, approval is always required.
	Required func(ctx context.Context, who Principal, args map[string]any) (bool, error)
	// Summary formats a human-readable approval prompt for the pending action.
	Summary func(args map[string]any) string
	// Reviewer optionally authorizes whether reviewer may act on owner's request.
	Reviewer func(ctx context.Context, reviewer Principal, owner Principal, args map[string]any) (bool, error)
	// IdempotencyKey derives a deterministic business key for cross-run deduplication.
	IdempotencyKey func(who Principal, args map[string]any) (string, error)
	// Reconcile queries downstream authoritative state for an in-flight or
	// uncertain operation using its deterministic idempotencyKey.
	Reconcile func(ctx context.Context, idempotencyKey string) (any, bool, error)
	// Write explicitly marks this tool as state-mutating for ValidateWriteTools.
	Write bool
}

// PendingToolApproval describes a tool invocation suspended awaiting review.
type PendingToolApproval struct {
	RunID          string         `json:"runId"`
	ToolName       string         `json:"toolName"`
	CallID         string         `json:"callId,omitempty"`
	Summary        string         `json:"summary,omitempty"`
	Args           map[string]any `json:"args,omitempty"`
	Owner          Principal      `json:"owner"`
	IdempotencyKey string         `json:"idempotencyKey,omitempty"`
	BusinessKey    string         `json:"businessKey,omitempty"`
	Status         string         `json:"status"`
}

// ApprovalDecision represents a reviewer's decision on a suspended tool call.
type ApprovalDecision struct {
	// Action must be "approve", "reject", or "reconcile".
	Action string `json:"action"`
	Reason string `json:"reason,omitempty"`
}

// ValidateWriteTools statically rejects any tool marked Write: true that lacks
// an Authorize or Approval guard.
func ValidateWriteTools(tools []*Tool) error {
	for _, t := range tools {
		if t == nil {
			return &AppError{Code: ErrInvalidInput, Detail: "nil tool"}
		}
		if t.write && (t.authorize == nil || t.approval == nil) {
			return &AppError{Code: ErrInvalidInput, Detail: "unguarded write tool: " + t.name}
		}
	}
	return nil
}

type approvalRunRecord struct {
	Scope          string          `json:"scope"`
	RunID          string          `json:"runId"`
	Owner          Principal       `json:"owner"`
	Status         string          `json:"status"`
	Turn           int             `json:"turn"`
	Messages       []ModelMessage  `json:"messages"`
	PendingTool    string          `json:"pendingTool"`
	PendingCallID  string          `json:"pendingCallId"`
	PendingArgs    map[string]any  `json:"pendingArgs"`
	RemainingCalls []ModelToolCall `json:"remainingCalls,omitempty"`
	Summary        string          `json:"summary,omitempty"`
	IdempotencyKey string          `json:"idempotencyKey,omitempty"`
	BusinessKey    string          `json:"businessKey,omitempty"`
	Receipts       []string        `json:"receipts"`
	ExecutedTools  []string        `json:"executedTools"`
	ModelCalls     int             `json:"modelCalls"`
	Usage          *Usage          `json:"usage,omitempty"`
	Reviewer       *Principal      `json:"reviewer,omitempty"`
	DecisionReason string          `json:"decisionReason,omitempty"`
}

func (r approvalRunRecord) pendingApproval() *PendingToolApproval {
	return &PendingToolApproval{
		RunID:          r.RunID,
		ToolName:       r.PendingTool,
		CallID:         r.PendingCallID,
		Summary:        r.Summary,
		Args:           cloneMap(r.PendingArgs),
		Owner:          r.Owner,
		IdempotencyKey: r.IdempotencyKey,
		BusinessKey:    r.BusinessKey,
		Status:         r.Status,
	}
}

type approvalBusinessRecord struct {
	Scope       string `json:"scope"`
	Tenant      string `json:"tenant"`
	ToolName    string `json:"toolName"`
	BusinessKey string `json:"businessKey"`
	Status      string `json:"status"` // "running", "completed", "failed"
	Output      string `json:"output,omitempty"`
	LastRunID   string `json:"lastRunId,omitempty"`
}

func generateRunID() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", &AppError{Code: ErrRuntimeFailed, Detail: "run id generation failed"}
	}
	return "run_" + hex.EncodeToString(b[:]), nil
}

func approvalRunKey(tenant, scope, runID string) string {
	return "approval.run.v1." + durableHash([]any{tenant, scope, runID})
}

func deriveApprovalKeys(tenant, scope, runID, toolName, callID string, approval *ToolApproval, who Principal, args map[string]any) (idempotencyKey string, businessKey string, err error) {
	if approval != nil && approval.IdempotencyKey != nil {
		rawKey, kerr := approval.IdempotencyKey(who, cloneMap(args))
		if kerr != nil {
			if appErr, ok := AsAppError(kerr); ok {
				return "", "", &AppError{Code: appErr.Code, Detail: toolName}
			}
			return "", "", &AppError{Code: ErrInvalidInput, Detail: "invalid idempotency key"}
		}
		if !validText(rawKey) || utf8.RuneCountInString(rawKey) > 512 {
			return "", "", &AppError{Code: ErrInvalidInput, Detail: "invalid idempotency key"}
		}
		hash := durableHash([]any{tenant, scope, toolName, rawKey})
		biz := "biz:" + hash
		return biz, biz, nil
	}
	return "run:" + durableHash([]any{tenant, scope, runID, toolName, callID}), "", nil
}

func (a *Agent) checkApprovalStoreTenant(tenant string) error {
	if a.approvalStore == nil {
		return &AppError{Code: ErrNotConfigured, Detail: "approval store required"}
	}
	if ts, ok := a.approvalStore.(TenantScopedCheckpointStore); ok && ts.Tenant() != "" && ts.Tenant() != tenant {
		return &AppError{Code: ErrDenied}
	}
	return nil
}

func saveJSONRecordCAS(ctx context.Context, store CheckpointStore, key string, expected *string, val any) (string, bool, error) {
	rawBytes, err := json.Marshal(val)
	if err != nil || len(rawBytes) > maxDurableRecordBytes || !utf8.Valid(rawBytes) {
		return "", false, &AppError{Code: ErrRuntimeFailed, Detail: "checkpoint serialization failed"}
	}
	raw := string(rawBytes)
	swapped, err := store.CompareAndSwap(ctx, key, expected, raw)
	if err != nil {
		if ctx.Err() != nil {
			return "", false, &AppError{Code: ErrAborted}
		}
		if appErr, ok := AsAppError(err); ok {
			return "", false, appErr
		}
		return "", false, &AppError{Code: ErrRuntimeFailed, Detail: "checkpoint write failed"}
	}
	return raw, swapped, nil
}

func (a *Agent) suspendForApproval(
	ctx context.Context,
	runID string,
	who Principal,
	turn int,
	messages []ModelMessage,
	tool *Tool,
	callID string,
	validatedArgs map[string]any,
	remainingCalls []ModelToolCall,
	receipts []string,
	executedTools []string,
	modelCalls int,
	usage *Usage,
	onEvent func(AgentEvent),
) (AgentResult, error) {
	if err := a.checkApprovalStoreTenant(who.Tenant); err != nil {
		return AgentResult{}, err
	}
	idemKey, bizKey, err := deriveApprovalKeys(who.Tenant, a.approvalScope, runID, tool.Name(), callID, tool.approval, who, validatedArgs)
	if err != nil {
		return AgentResult{}, err
	}
	summary := ""
	if tool.approval.Summary != nil {
		summary = tool.approval.Summary(cloneMap(validatedArgs))
	}

	rec := approvalRunRecord{
		Scope:          a.approvalScope,
		RunID:          runID,
		Owner:          who,
		Status:         "pending",
		Turn:           turn,
		Messages:       slices.Clone(messages),
		PendingTool:    tool.Name(),
		PendingCallID:  callID,
		PendingArgs:    cloneMap(validatedArgs),
		RemainingCalls: slices.Clone(remainingCalls),
		Summary:        summary,
		IdempotencyKey: idemKey,
		BusinessKey:    bizKey,
		Receipts:       slices.Clone(receipts),
		ExecutedTools:  slices.Clone(executedTools),
		ModelCalls:     modelCalls,
		Usage:          cloneUsage(usage),
	}

	runKey := approvalRunKey(who.Tenant, a.approvalScope, runID)
	if _, swapped, err := saveJSONRecordCAS(ctx, a.approvalStore, runKey, nil, rec); err != nil {
		return AgentResult{}, err
	} else if !swapped {
		return AgentResult{}, &AppError{Code: ErrRevisionConflict, Detail: "approval checkpoint already exists"}
	}

	pending := rec.pendingApproval()
	if onEvent != nil {
		onEvent(AgentEvent{
			Type:     AgentEventInterrupt,
			Turn:     turn,
			ToolName: tool.Name(),
			Approval: pending,
		})
	}
	return AgentResult{
		Status:          "pending_approval",
		RunID:           runID,
		PendingApproval: pending,
		Receipts:        slices.Clone(receipts),
		ExecutedTools:   slices.Clone(executedTools),
		ModelCalls:      modelCalls,
		Usage:           cloneUsage(usage),
	}, nil
}

// ResumeApproval verifies reviewer identity, tenant match, SoD (reviewer != owner),
// and optional Reviewer predicate, transitions the approval checkpoint via CAS,
// enforces cross-run business-key idempotency/reconciliation, and resumes the agent loop.
func (a *Agent) ResumeApproval(ctx context.Context, reviewer Principal, runID string, decision ApprovalDecision) (AgentResult, error) {
	return a.ResumeApprovalStream(ctx, reviewer, runID, decision, nil)
}

// ResumeApprovalStream resumes a pending or running tool approval with streaming AgentEvents.
func (a *Agent) ResumeApprovalStream(ctx context.Context, reviewer Principal, runID string, decision ApprovalDecision, onEvent func(AgentEvent)) (AgentResult, error) {
	if a == nil {
		return AgentResult{}, &AppError{Code: ErrInvalidInput, Detail: "nil agent"}
	}
	if err := checkContextAborted(ctx); err != nil {
		return AgentResult{}, err
	}
	if !validDurableID(runID) {
		return AgentResult{}, &AppError{Code: ErrInvalidInput, Detail: "invalid run id"}
	}
	if decision.Action != "approve" && decision.Action != "reject" && decision.Action != "reconcile" {
		return AgentResult{}, &AppError{Code: ErrInvalidInput, Detail: "invalid approval action"}
	}
	rev, err := ValidatePrincipal(reviewer)
	if err != nil {
		return AgentResult{}, err
	}
	if !validDurableID(rev.Tenant) || !validDurableID(rev.User) {
		return AgentResult{}, &AppError{Code: ErrDenied}
	}
	if err := a.checkApprovalStoreTenant(rev.Tenant); err != nil {
		return AgentResult{}, err
	}

	runCtx, cancel := context.WithTimeout(ctx, a.timeout)
	defer cancel()
	if RunStateFromContext(runCtx) == nil {
		runCtx = ContextWithRunState(runCtx, NewRunState())
	}

	runKey := approvalRunKey(rev.Tenant, a.approvalScope, runID)
	raw, exists, err := a.approvalStore.Read(runCtx, runKey)
	if err != nil {
		if runCtx.Err() != nil {
			return AgentResult{}, &AppError{Code: ErrAborted}
		}
		if appErr, ok := AsAppError(err); ok {
			return AgentResult{}, appErr
		}
		return AgentResult{}, &AppError{Code: ErrRuntimeFailed, Detail: "checkpoint read failed"}
	}
	if !exists {
		return AgentResult{}, &AppError{Code: ErrDenied}
	}

	var rec approvalRunRecord
	if err := json.Unmarshal([]byte(raw), &rec); err != nil ||
		rec.Scope != a.approvalScope ||
		rec.RunID != runID ||
		rec.Owner.Tenant != rev.Tenant {
		return AgentResult{}, &AppError{Code: ErrDenied}
	}

	// Separation of Duties: owner cannot self-approve, reject, or reconcile.
	if rev.User == rec.Owner.User {
		return AgentResult{}, &AppError{Code: ErrDenied, Detail: "owner cannot self-approve"}
	}

	tool, exists := a.toolsByName[rec.PendingTool]
	if !exists || tool.approval == nil {
		return AgentResult{}, &AppError{Code: ErrDenied, Detail: rec.PendingTool}
	}

	validatedArgs, err := validateObjectArgs(rec.PendingArgs, tool.params, tool.name)
	if err != nil {
		return AgentResult{}, err
	}
	if err := runCheckAccess(runCtx, a.checkAccess); err != nil {
		return AgentResult{}, err
	}
	allowed, err := tool.authorize(runCtx, rec.Owner, cloneMap(validatedArgs))
	if err != nil {
		if runCtx.Err() != nil {
			return AgentResult{}, &AppError{Code: ErrAborted}
		}
		if appErr, ok := AsAppError(err); ok && (appErr.Code == ErrDenied || appErr.Code == ErrAborted) {
			return AgentResult{}, &AppError{Code: appErr.Code, Detail: tool.name}
		}
		return AgentResult{}, &AppError{Code: ErrDenied, Detail: tool.name}
	}
	if !allowed {
		return AgentResult{}, &AppError{Code: ErrDenied, Detail: tool.name}
	}
	if tool.approval.Reviewer != nil {
		ok, err := tool.approval.Reviewer(runCtx, rev, rec.Owner, cloneMap(validatedArgs))
		if err != nil {
			if runCtx.Err() != nil {
				return AgentResult{}, &AppError{Code: ErrAborted}
			}
			return AgentResult{}, &AppError{Code: ErrDenied, Detail: tool.name}
		}
		if !ok {
			return AgentResult{}, &AppError{Code: ErrDenied, Detail: tool.name}
		}
	}

	if decision.Action == "reject" {
		if rec.Status != "pending" {
			return AgentResult{}, &AppError{Code: ErrRevisionConflict, Detail: "approval not pending"}
		}
		rec.Status = "rejected"
		rec.Reviewer = &rev
		rec.DecisionReason = decision.Reason
		if _, swapped, err := saveJSONRecordCAS(runCtx, a.approvalStore, runKey, &raw, rec); err != nil {
			return AgentResult{}, err
		} else if !swapped {
			return AgentResult{}, &AppError{Code: ErrRevisionConflict, Detail: "approval state conflict"}
		}
		return AgentResult{
			Status:          "rejected",
			RunID:           runID,
			PendingApproval: rec.pendingApproval(),
			Receipts:        slices.Clone(rec.Receipts),
			ExecutedTools:   slices.Clone(rec.ExecutedTools),
			ModelCalls:      rec.ModelCalls,
			Usage:           cloneUsage(rec.Usage),
		}, nil
	}

	// Claim run transition -> "running" via CAS.
	var claimRaw string
	switch decision.Action {
	case "approve":
		if rec.Status != "pending" {
			return AgentResult{}, &AppError{Code: ErrRevisionConflict, Detail: "approval not pending"}
		}
		rec.Status = "running"
		rec.Reviewer = &rev
		rec.DecisionReason = decision.Reason
		savedRaw, swapped, err := saveJSONRecordCAS(runCtx, a.approvalStore, runKey, &raw, rec)
		if err != nil {
			return AgentResult{}, err
		}
		if !swapped {
			return AgentResult{}, &AppError{Code: ErrRevisionConflict, Detail: "approval state conflict"}
		}
		claimRaw = savedRaw
	case "reconcile":
		if rec.Status == "pending" {
			rec.Status = "running"
			rec.Reviewer = &rev
			rec.DecisionReason = decision.Reason
			savedRaw, swapped, err := saveJSONRecordCAS(runCtx, a.approvalStore, runKey, &raw, rec)
			if err != nil {
				return AgentResult{}, err
			}
			if !swapped {
				return AgentResult{}, &AppError{Code: ErrRevisionConflict, Detail: "approval state conflict"}
			}
			claimRaw = savedRaw
		} else if rec.Status == "running" {
			claimRaw = raw
		} else {
			return AgentResult{}, &AppError{Code: ErrRevisionConflict, Detail: "approval not pending or running"}
		}
	}

	toolOut, resErr, stillRunning := a.resolveOrExecuteApproved(runCtx, runKey, &claimRaw, &rec, tool, validatedArgs, decision.Action, onEvent)
	if resErr != nil {
		if stillRunning {
			return AgentResult{
				Status:          "running",
				RunID:           runID,
				PendingApproval: rec.pendingApproval(),
				Receipts:        slices.Clone(rec.Receipts),
				ExecutedTools:   slices.Clone(rec.ExecutedTools),
				ModelCalls:      rec.ModelCalls,
				Usage:           cloneUsage(rec.Usage),
			}, resErr
		}
		return AgentResult{}, resErr
	}
	if stillRunning {
		return AgentResult{
			Status:          "running",
			RunID:           runID,
			PendingApproval: rec.pendingApproval(),
			Receipts:        slices.Clone(rec.Receipts),
			ExecutedTools:   slices.Clone(rec.ExecutedTools),
			ModelCalls:      rec.ModelCalls,
			Usage:           cloneUsage(rec.Usage),
		}, nil
	}

	// Mark run checkpoint completed.
	rec.Status = "completed"
	if _, swapped, err := saveJSONRecordCAS(runCtx, a.approvalStore, runKey, &claimRaw, rec); err != nil {
		return AgentResult{}, err
	} else if !swapped {
		return AgentResult{}, &AppError{Code: ErrRevisionConflict, Detail: "approval completion conflict"}
	}

	messages := slices.Clone(rec.Messages)
	messages = append(messages, ModelMessage{
		Role:       "tool",
		ToolCallID: rec.PendingCallID,
		ToolName:   tool.Name(),
		Content:    toolOut,
	})
	receipts := append(slices.Clone(rec.Receipts), tool.Name())
	executedTools := append(slices.Clone(rec.ExecutedTools), tool.Name())

	var usageAgg usageAccumulator
	if rec.Usage != nil {
		if err := usageAgg.add(rec.Usage); err != nil {
			return AgentResult{}, err
		}
	}

	runStart := time.Now()
	// Execute any remaining tool calls from the suspended turn.
	if len(rec.RemainingCalls) > 0 {
		allowedMap := make(map[string]*Tool, len(a.toolsByName))
		for k, v := range a.toolsByName {
			allowedMap[k] = v
		}
		// Apply FilterTools middleware before executing remaining calls.
		visible, err := a.applyFilterTools(runCtx, rec.Owner)
		if err != nil {
			return AgentResult{}, err
		}
		allowedMap = visible

		for i, tc := range rec.RemainingCalls {
			remTool, ok := allowedMap[tc.Name]
			if !ok {
				if onEvent != nil {
					onEvent(AgentEvent{Type: AgentEventToolError, Turn: rec.Turn, ToolName: tc.Name, ErrorCode: ErrDenied})
				}
				return AgentResult{}, &AppError{Code: ErrDenied, Detail: tc.Name}
			}
			callID := tc.ID
			if callID == "" {
				callID = fmt.Sprintf("call_%d_rem_%d", rec.Turn, i)
			}
			if remTool.approval != nil {
				remArgs, err := a.authorizeToolForApproval(runCtx, rec.Owner, remTool, tc.Args)
				if err != nil {
					return AgentResult{}, err
				}
				needApproval, err := isToolApprovalRequired(runCtx, rec.Owner, remTool, remArgs)
				if err != nil {
					return AgentResult{}, err
				}
				if needApproval {
					nextRunID, err := generateRunID()
					if err != nil {
						return AgentResult{}, err
					}
					return a.suspendForApproval(
						runCtx, nextRunID, rec.Owner, rec.Turn, messages,
						remTool, callID, remArgs, rec.RemainingCalls[i+1:],
						receipts, executedTools, rec.ModelCalls, usageAgg.finalize(), onEvent,
					)
				}
			}
			out, err := a.invokeToolWithMiddleware(runCtx, rec.Turn, callID, remTool, ToolContext{
				Principal:   rec.Owner,
				CheckAccess: a.checkAccess,
			}, tc.Args, onEvent)
			if err != nil {
				return AgentResult{}, err
			}
			receipts = append(receipts, remTool.Name())
			executedTools = append(executedTools, remTool.Name())
			messages = append(messages, ModelMessage{
				Role:       "tool",
				ToolCallID: callID,
				ToolName:   remTool.Name(),
				Content:    out,
			})
		}
	}

	return a.runLoop(runCtx, runID, rec.Owner, messages, receipts, executedTools, rec.ModelCalls, &usageAgg, runStart, onEvent)
}

func (a *Agent) resolveOrExecuteApproved(
	ctx context.Context,
	runKey string,
	claimRaw *string,
	rec *approvalRunRecord,
	tool *Tool,
	validatedArgs map[string]any,
	action string,
	onEvent func(AgentEvent),
) (out string, err error, stillRunning bool) {
	if action == "reconcile" {
		if rec.BusinessKey != "" {
			rawBiz, exists, rerr := a.approvalStore.Read(ctx, rec.BusinessKey)
			if rerr != nil {
				return "", &AppError{Code: ErrRuntimeFailed, Detail: "business key read failed"}, true
			}
			if exists {
				bizRec, derr := decodeBusinessRecord(rawBiz, rec.Owner.Tenant, a.approvalScope, tool.Name())
				if derr != nil {
					return "", derr, true
				}
				if bizRec.Status == "completed" {
					if _, verr := validateStoredToolOutput(tool, bizRec.Output); verr != nil {
						return "", verr, true
					}
					return bizRec.Output, nil, false
				}
			}
		}
		if tool.approval.Reconcile == nil {
			return "", &AppError{Code: ErrNotConfigured, Detail: "reconcile callback required"}, true
		}
		outVal, found, recErr := tool.approval.Reconcile(ctx, rec.IdempotencyKey)
		if recErr != nil {
			if ctx.Err() != nil {
				return "", &AppError{Code: ErrAborted}, true
			}
			return "", &AppError{Code: ErrRuntimeFailed, Detail: "reconcile failed"}, true
		}
		if !found {
			return "", nil, true
		}
		outStr, merr := tool.validateAndMarshalOutput(outVal)
		if merr != nil {
			return "", merr, true
		}
		if rec.BusinessKey != "" {
			if uerr := a.upsertBusinessCompleted(ctx, rec.BusinessKey, rec.Owner.Tenant, tool.Name(), rec.RunID, outStr); uerr != nil {
				return "", uerr, true
			}
		}
		return outStr, nil, false
	}

	// action == "approve"
	var bizClaimRaw string
	hasBizClaim := false
	if rec.BusinessKey != "" {
		for {
			rawBiz, exists, rerr := a.approvalStore.Read(ctx, rec.BusinessKey)
			if rerr != nil {
				return "", &AppError{Code: ErrRuntimeFailed, Detail: "business key read failed"}, true
			}
			if exists {
				bizRec, derr := decodeBusinessRecord(rawBiz, rec.Owner.Tenant, a.approvalScope, tool.Name())
				if derr != nil {
					return "", derr, true
				}
				switch bizRec.Status {
				case "completed":
					if _, verr := validateStoredToolOutput(tool, bizRec.Output); verr != nil {
						return "", verr, true
					}
					return bizRec.Output, nil, false
				case "running":
					if tool.approval.Reconcile != nil {
						outVal, found, recErr := tool.approval.Reconcile(ctx, rec.IdempotencyKey)
						if recErr != nil {
							if ctx.Err() != nil {
								return "", &AppError{Code: ErrAborted}, true
							}
							return "", &AppError{Code: ErrRuntimeFailed, Detail: "reconcile failed"}, true
						}
						if found {
							outStr, merr := tool.validateAndMarshalOutput(outVal)
							if merr != nil {
								return "", merr, true
							}
							bizRec.Status = "completed"
							bizRec.Output = outStr
							bizRec.LastRunID = rec.RunID
							if _, swapped, serr := saveJSONRecordCAS(ctx, a.approvalStore, rec.BusinessKey, &rawBiz, bizRec); serr != nil {
								return "", serr, true
							} else if !swapped {
								continue
							}
							return outStr, nil, false
						}
					}
					return "", &AppError{Code: ErrRevisionConflict, Detail: "business operation in flight"}, true
				case "failed":
					bizRec.Status = "running"
					bizRec.LastRunID = rec.RunID
					saved, swapped, serr := saveJSONRecordCAS(ctx, a.approvalStore, rec.BusinessKey, &rawBiz, bizRec)
					if serr != nil {
						return "", serr, true
					}
					if !swapped {
						continue
					}
					bizClaimRaw = saved
					hasBizClaim = true
				default:
					return "", &AppError{Code: ErrRuntimeFailed, Detail: "invalid business record"}, true
				}
				break
			}
			newBiz := approvalBusinessRecord{
				Scope:       a.approvalScope,
				Tenant:      rec.Owner.Tenant,
				ToolName:    tool.Name(),
				BusinessKey: rec.BusinessKey,
				Status:      "running",
				LastRunID:   rec.RunID,
			}
			saved, swapped, serr := saveJSONRecordCAS(ctx, a.approvalStore, rec.BusinessKey, nil, newBiz)
			if serr != nil {
				return "", serr, true
			}
			if !swapped {
				continue
			}
			bizClaimRaw = saved
			hasBizClaim = true
			break
		}
	}

	toolOut, execErr := a.invokeToolWithMiddleware(ctx, rec.Turn, rec.PendingCallID, tool, ToolContext{
		Principal:      rec.Owner,
		CheckAccess:    a.checkAccess,
		IdempotencyKey: rec.IdempotencyKey,
	}, validatedArgs, onEvent)
	if execErr != nil {
		if tool.approval.Reconcile != nil {
			// Keep run and business record in "running" state for explicit reconciliation.
			return "", execErr, true
		}
		if hasBizClaim {
			failBiz := approvalBusinessRecord{
				Scope:       a.approvalScope,
				Tenant:      rec.Owner.Tenant,
				ToolName:    tool.Name(),
				BusinessKey: rec.BusinessKey,
				Status:      "failed",
				LastRunID:   rec.RunID,
			}
			_, _, _ = saveJSONRecordCAS(ctx, a.approvalStore, rec.BusinessKey, &bizClaimRaw, failBiz)
		}
		rec.Status = "failed"
		_, _, _ = saveJSONRecordCAS(ctx, a.approvalStore, runKey, claimRaw, *rec)
		return "", execErr, false
	}

	if hasBizClaim {
		doneBiz := approvalBusinessRecord{
			Scope:       a.approvalScope,
			Tenant:      rec.Owner.Tenant,
			ToolName:    tool.Name(),
			BusinessKey: rec.BusinessKey,
			Status:      "completed",
			Output:      toolOut,
			LastRunID:   rec.RunID,
		}
		if _, swapped, serr := saveJSONRecordCAS(ctx, a.approvalStore, rec.BusinessKey, &bizClaimRaw, doneBiz); serr != nil {
			return "", serr, true
		} else if !swapped {
			return "", &AppError{Code: ErrRevisionConflict, Detail: "business receipt finalization conflict"}, true
		}
	}
	return toolOut, nil, false
}

func (a *Agent) upsertBusinessCompleted(ctx context.Context, bizKey, tenant, toolName, runID, output string) error {
	for i := 0; i < 4; i++ {
		rawBiz, exists, err := a.approvalStore.Read(ctx, bizKey)
		if err != nil {
			return &AppError{Code: ErrRuntimeFailed, Detail: "business key read failed"}
		}
		var expected *string
		if exists {
			if _, derr := decodeBusinessRecord(rawBiz, tenant, a.approvalScope, toolName); derr != nil {
				return derr
			}
			expected = &rawBiz
		}
		rec := approvalBusinessRecord{
			Scope:       a.approvalScope,
			Tenant:      tenant,
			ToolName:    toolName,
			BusinessKey: bizKey,
			Status:      "completed",
			Output:      output,
			LastRunID:   runID,
		}
		_, swapped, serr := saveJSONRecordCAS(ctx, a.approvalStore, bizKey, expected, rec)
		if serr != nil {
			return serr
		}
		if swapped {
			return nil
		}
	}
	return &AppError{Code: ErrRevisionConflict, Detail: "business receipt conflict"}
}

func decodeBusinessRecord(raw, tenant, scope, toolName string) (approvalBusinessRecord, error) {
	var rec approvalBusinessRecord
	if err := json.Unmarshal([]byte(raw), &rec); err != nil {
		return approvalBusinessRecord{}, &AppError{Code: ErrRuntimeFailed, Detail: "invalid business record"}
	}
	if rec.Tenant != tenant || rec.Scope != scope || rec.ToolName != toolName {
		return approvalBusinessRecord{}, &AppError{Code: ErrDenied}
	}
	return rec, nil
}

func validateStoredToolOutput(tool *Tool, raw string) (string, error) {
	if len(raw) == 0 || len(raw) > maxToolOutputBytes || !utf8.ValidString(raw) {
		return "", &AppError{Code: ErrInvalidOutput, Detail: tool.name}
	}
	if tool.output != nil {
		var decoded any
		if err := json.Unmarshal([]byte(raw), &decoded); err != nil {
			return "", &AppError{Code: ErrInvalidOutput, Detail: tool.name}
		}
		if _, err := validateValueNode(decoded, tool.output, tool.name, ErrInvalidOutput); err != nil {
			return "", err
		}
	}
	return raw, nil
}

func (a *Agent) authorizeToolForApproval(ctx context.Context, who Principal, tool *Tool, args map[string]any) (map[string]any, error) {
	if args == nil {
		args = map[string]any{}
	}
	validatedArgs, err := validateObjectArgs(args, tool.params, tool.name)
	if err != nil {
		return nil, err
	}
	if err := runCheckAccess(ctx, a.checkAccess); err != nil {
		return nil, err
	}
	allowed, err := tool.authorize(ctx, who, cloneMap(validatedArgs))
	if err != nil {
		if ctx.Err() != nil {
			return nil, &AppError{Code: ErrAborted}
		}
		if appErr, ok := AsAppError(err); ok && (appErr.Code == ErrDenied || appErr.Code == ErrAborted) {
			return nil, &AppError{Code: appErr.Code, Detail: tool.name}
		}
		return nil, &AppError{Code: ErrDenied, Detail: tool.name}
	}
	if !allowed {
		return nil, &AppError{Code: ErrDenied, Detail: tool.name}
	}
	return validatedArgs, nil
}

func isToolApprovalRequired(ctx context.Context, who Principal, tool *Tool, validatedArgs map[string]any) (bool, error) {
	if tool.approval == nil {
		return false, nil
	}
	if tool.approval.Required == nil {
		return true, nil
	}
	req, err := tool.approval.Required(ctx, who, cloneMap(validatedArgs))
	if err != nil {
		if ctx.Err() != nil {
			return false, &AppError{Code: ErrAborted}
		}
		if appErr, ok := AsAppError(err); ok {
			return false, &AppError{Code: appErr.Code, Detail: tool.name}
		}
		return false, &AppError{Code: ErrDenied, Detail: tool.name}
	}
	return req, nil
}

func cloneUsage(u *Usage) *Usage {
	if u == nil {
		return nil
	}
	cp := *u
	if u.CacheReadTokens != nil {
		v := *u.CacheReadTokens
		cp.CacheReadTokens = &v
	}
	return &cp
}
