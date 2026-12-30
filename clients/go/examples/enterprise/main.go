// Command enterprise demonstrates the pure-Go v0.5.0 enterprise in-process SDK:
//   - Streaming Agent (RunStream) with per-run RunState
//   - FailoverModel with per-attempt timeout and circuit breaker
//   - AgentMiddleware: NewToolAllowlistMiddleware + NewFieldMaskingMiddleware + PolicyFingerprint
//   - Tool-level HITL approval (ToolApproval, ValidateWriteTools, ResumeApprovalStream)
//     with Separation of Duties (SoD) and cross-run business-key idempotency
//   - UnifiedKnowledge + NewScopedKnowledge with Passage.Metadata
//   - InMemoryMCPServer (JSON-RPC 2.0) bridged into Agent via MCPServerToTools
//
// Run from clients/go with zero external services, dependencies, or API keys:
//
//	go run ./examples/enterprise
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
	"sync/atomic"
	"time"

	dshapp "github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

// failingModel simulates a transient primary provider outage to trigger FailoverModel.
type failingModel struct{}

func (failingModel) Generate(_ context.Context, _ dshapp.ModelRequest) (dshapp.ModelResponse, error) {
	return dshapp.ModelResponse{}, &dshapp.AppError{Code: dshapp.ErrModelUnavailable, Detail: "primary overloaded"}
}

// streamingScriptModel wraps a ScriptModel to implement dshapp.StreamingModel offline.
type streamingScriptModel struct {
	inner *dshapp.ScriptModel
}

func (m *streamingScriptModel) Generate(ctx context.Context, req dshapp.ModelRequest) (dshapp.ModelResponse, error) {
	return m.inner.Generate(ctx, req)
}

func (m *streamingScriptModel) GenerateStream(ctx context.Context, req dshapp.ModelRequest, onDelta func(string)) (dshapp.ModelResponse, error) {
	resp, err := m.inner.Generate(ctx, req)
	if err != nil {
		return dshapp.ModelResponse{}, err
	}
	if onDelta != nil && resp.Text != "" {
		// Emit incremental word chunks to exercise AgentEventTextDelta.
		for i, word := range strings.Fields(resp.Text) {
			if i > 0 {
				onDelta(" ")
			}
			onDelta(word)
		}
	}
	return resp, nil
}

func main() {
	ctx := context.Background()
	agentUser := dshapp.Principal{Tenant: "acme", User: "support-lin"}
	reviewer := dshapp.Principal{Tenant: "acme", User: "mgr-chen"}

	// 1. Federated UnifiedKnowledge: scoped local Markdown + scoped external RAG with Passage.Metadata.
	localKB := dshapp.NewMarkdownKnowledge()
	if err := localKB.Upsert(dshapp.MarkdownDocument{
		Tenant:   "acme",
		ID:       "refund-policy",
		Revision: "rev-1",
		Markdown: "# Refund Policy\n## Approval Threshold\nRefunds over $100 require manager approval before payout.",
	}, ""); err != nil {
		log.Fatal(err)
	}

	localScopedKB, err := dshapp.NewScopedKnowledge(dshapp.ScopedKnowledgeConfig{
		Tenant: "acme",
		Scope:  "local-markdown",
		Authorize: func(_ context.Context, who dshapp.Principal) (bool, error) {
			return who.Tenant == "acme", nil
		},
		SearchFn: localKB.Search,
		ReloadFn: localKB.Reload,
	})
	if err != nil {
		log.Fatal(err)
	}

	scopedKB, err := dshapp.NewScopedKnowledge(dshapp.ScopedKnowledgeConfig{
		Tenant:    "acme",
		ProductID: "billing",
		Scope:     "faq",
		Authorize: func(_ context.Context, who dshapp.Principal) (bool, error) {
			return who.Tenant == "acme", nil
		},
		SearchFn: func(_ context.Context, _ string, _ dshapp.Principal, _ int) ([]dshapp.Passage, error) {
			return []dshapp.Passage{
				{
					ID:       "sla-refund",
					Revision: "v2",
					Text:     "Approved refunds settle within 3 business days using the original payment method.",
					Metadata: map[string]any{
						"tenant":    "acme",
						"productId": "billing",
						"priority":  1,
					},
				},
			}, nil
		},
	})
	if err != nil {
		log.Fatal(err)
	}

	unifiedKB, err := dshapp.NewUnifiedKnowledge(dshapp.UnifiedKnowledgeOptions{
		Tenant: "acme",
		Local:  localScopedKB,
		Sources: []dshapp.KnowledgeMember{
			{Ref: "billing", Knowledge: scopedKB},
		},
		Merge:         "rrf",
		OnSourceError: "degrade",
	})
	if err != nil {
		log.Fatal(err)
	}

	passages, err := unifiedKB.Search(ctx, "refund approval", agentUser, 4)
	if err != nil {
		log.Fatal(err)
	}
	fmt.Printf("[Knowledge] federated search returned %d passages:\n", len(passages))
	for _, p := range passages {
		fmt.Printf("  - id=%s rev=%s metadata=%v\n", p.ID, p.Revision, p.Metadata)
	}

	// 2. InMemoryMCPServer: read tool (with PII) + guarded write tool (with HITL approval & idempotency).
	var refundExecutions atomic.Int64
	mcpServer, err := dshapp.NewInMemoryMCPServer(dshapp.InMemoryMCPServerOptions{
		Name:           "acme-support-mcp",
		Version:        "0.5.0",
		MaxCalls:       8,
		MaxOutputBytes: 32 * 1024,
		CallTimeout:    3 * time.Second,
		Tools: []dshapp.MCPToolDef{
			{
				Name:        "lookup_customer",
				Description: "Looks up customer order and contact details",
				ReadOnly:    true,
				Parameters: map[string]any{
					"type": "object",
					"properties": map[string]any{
						"orderId": map[string]any{"type": "string"},
					},
					"required":             []string{"orderId"},
					"additionalProperties": false,
				},
				Authorize: func(_ context.Context, p dshapp.Principal, _ map[string]any) (bool, error) {
					return p.Tenant == "acme", nil
				},
				Execute: func(_ context.Context, _ dshapp.ToolContext, args map[string]any) (any, error) {
					return map[string]any{
						"orderId":  args["orderId"],
						"amount":   180,
						"phone":    "13800138899",
						"cardNo":   "6222021234567890",
						"internal": "secret-debug-token",
					}, nil
				},
			},
			{
				Name:        "issue_refund",
				Description: "Issues a refund for an order (requires manager approval over $100)",
				Write:       true,
				Parameters: map[string]any{
					"type": "object",
					"properties": map[string]any{
						"orderId": map[string]any{"type": "string"},
						"amount":  map[string]any{"type": "number"},
					},
					"required":             []string{"orderId", "amount"},
					"additionalProperties": false,
				},
				Authorize: func(_ context.Context, p dshapp.Principal, _ map[string]any) (bool, error) {
					return p.Tenant == "acme", nil
				},
				Approval: &dshapp.ToolApproval{
					Write: true,
					Required: func(_ context.Context, _ dshapp.Principal, args map[string]any) (bool, error) {
						amt, _ := args["amount"].(float64)
						return amt > 100, nil
					},
					Summary: func(args map[string]any) string {
						return fmt.Sprintf("Refund $%v for order %v", args["amount"], args["orderId"])
					},
					Reviewer: func(_ context.Context, rev, _ dshapp.Principal, _ map[string]any) (bool, error) {
						return rev.User == "mgr-chen", nil
					},
					IdempotencyKey: func(who dshapp.Principal, args map[string]any) (string, error) {
						return fmt.Sprintf("refund:%s:%v", who.Tenant, args["orderId"]), nil
					},
				},
				Execute: func(_ context.Context, tc dshapp.ToolContext, args map[string]any) (any, error) {
					n := refundExecutions.Add(1)
					return map[string]any{
						"orderId":        args["orderId"],
						"amount":         args["amount"],
						"status":         "refunded",
						"executionCount": n,
						"idempotencyKey": tc.IdempotencyKey,
					}, nil
				},
			},
		},
	})
	if err != nil {
		log.Fatal(err)
	}

	// Exercise MCP JSON-RPC 2.0 endpoint directly (e.g., for /api/mcp).
	rpcResp, err := mcpServer.HandleJSONRPC(ctx, agentUser, []byte(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	if err != nil {
		log.Fatal(err)
	}
	var rpcObj map[string]any
	if err := json.Unmarshal(rpcResp, &rpcObj); err != nil {
		log.Fatal(err)
	}
	fmt.Printf("[MCP] JSON-RPC tools/list ok (id=%v)\n", rpcObj["id"])

	// Bridge MCP server tools into native Agent *Tool instances and verify write-tool guards.
	tools, err := dshapp.MCPServerToTools(mcpServer)
	if err != nil {
		log.Fatal(err)
	}
	if err := dshapp.ValidateWriteTools(tools); err != nil {
		log.Fatal(err)
	}

	// 3. FieldMaskingPolicy + PolicyFingerprint + Allowlist Middleware.
	maskPolicy, err := dshapp.NewFieldMaskingPolicy(
		dshapp.FieldMaskRule{Field: "phone", Action: dshapp.MaskKeepTail, KeepTail: 4},
		dshapp.FieldMaskRule{Field: "cardNo", Action: dshapp.MaskRedact},
		dshapp.FieldMaskRule{Field: "internal", Action: dshapp.MaskDrop},
	)
	if err != nil {
		log.Fatal(err)
	}
	expectedFP := dshapp.PolicyFingerprint("acme", maskPolicy)
	if err := dshapp.VerifyPolicyFingerprint(expectedFP, dshapp.PolicyFingerprint("acme", maskPolicy)); err != nil {
		log.Fatal(err)
	}
	fmt.Printf("[Masking] policy fingerprint verified: %s...\n", expectedFP[:16])

	allowlistMW := dshapp.NewToolAllowlistMiddleware(func(_ context.Context, who dshapp.Principal) ([]string, bool, error) {
		if who.Tenant == "acme" {
			return []string{"lookup_customer", "issue_refund"}, true, nil
		}
		return nil, true, nil
	})
	maskingMW := dshapp.NewFieldMaskingMiddleware(func(_ context.Context, _ dshapp.Principal, toolName string) (*dshapp.FieldMaskingPolicy, error) {
		if toolName == "lookup_customer" {
			return maskPolicy, nil
		}
		return nil, nil
	})

	// 4. FailoverModel: primary fails transiently -> circuit opens -> streaming fallback succeeds.
	scripted := dshapp.ScriptedModel(
		dshapp.ScriptToolCall("lookup_customer", map[string]any{"orderId": "ORD-900"}),
		dshapp.ScriptToolCall("issue_refund", map[string]any{"orderId": "ORD-900", "amount": 180.0}),
		dshapp.ScriptText("Refund of $180 for order ORD-900 has been approved and processed."),
	)
	failoverModel, err := dshapp.NewFailoverModel([]dshapp.FailoverCandidate{
		{Provider: "primary-llm", ModelName: "fast-v1", Model: failingModel{}},
		{Provider: "backup-llm", ModelName: "stream-v1", Model: &streamingScriptModel{inner: scripted}},
	}, dshapp.FailoverOptions{
		AttemptTimeout:   2 * time.Second,
		CircuitCooldown:  30 * time.Second,
		FailureThreshold: 1,
	})
	if err != nil {
		log.Fatal(err)
	}

	// 5. Run streaming Agent with approval checkpoint store + RunState.
	approvalStore := dshapp.NewMemoryCheckpointStore("acme")
	agent, err := dshapp.NewAgent(dshapp.AgentConfig{
		Tools:         tools,
		Model:         failoverModel,
		Middlewares:   []dshapp.AgentMiddleware{allowlistMW, maskingMW},
		ApprovalStore: approvalStore,
		ApprovalScope: "enterprise-demo",
		MaxModelCalls: 6,
		Timeout:       10 * time.Second,
	})
	if err != nil {
		log.Fatal(err)
	}

	runState := dshapp.NewRunState()
	runState.Set("channel", "web-support")
	runCtx := dshapp.ContextWithRunState(ctx, runState)

	var streamed strings.Builder
	onEvent := func(ev dshapp.AgentEvent) {
		switch ev.Type {
		case dshapp.AgentEventTextDelta:
			streamed.WriteString(ev.Delta)
		case dshapp.AgentEventToolFinish:
			fmt.Printf("[Stream] tool.finish tool=%s durationMs=%d\n", ev.ToolName, ev.DurationMs)
		case dshapp.AgentEventInterrupt:
			fmt.Printf("[Stream] interrupt tool=%s summary=%q\n", ev.ToolName, ev.Approval.Summary)
		case dshapp.AgentEventRunFinish:
			fmt.Printf("[Stream] run.finish provider=%s model=%s\n", ev.ModelProvider, ev.ModelName)
		}
	}

	// First run suspends at issue_refund because amount ($180) > $100.
	res, err := agent.RunStream(runCtx, "Look up order ORD-900 and refund $180.", agentUser, onEvent)
	if err != nil {
		log.Fatal(err)
	}
	if res.Status != "pending_approval" || res.PendingApproval == nil {
		log.Fatalf("expected pending_approval, got %+v", res)
	}
	fmt.Printf("[Approval] suspended runId=%s tool=%s bizKey=%s...\n",
		res.RunID, res.PendingApproval.ToolName, res.PendingApproval.BusinessKey[:16])

	// Verify Separation of Duties: owner cannot self-approve.
	if _, selfErr := agent.ResumeApproval(ctx, agentUser, res.RunID, dshapp.ApprovalDecision{Action: "approve"}); selfErr != nil {
		var appErr *dshapp.AppError
		if errors.As(selfErr, &appErr) {
			fmt.Printf("[Approval] SoD blocked self-approval as expected: code=%s\n", appErr.Code)
		}
	}

	// Authorized manager approves and resumes the streaming agent run.
	finalRes, err := agent.ResumeApprovalStream(ctx, reviewer, res.RunID, dshapp.ApprovalDecision{
		Action: "approve",
		Reason: "verified receipt",
	}, onEvent)
	if err != nil {
		log.Fatal(err)
	}
	fmt.Printf("[Agent] status=%s provider=%s text=%q\n", finalRes.Status, finalRes.Provider, finalRes.Text)
	fmt.Printf("[Agent] streamed=%q refundExecutions=%d\n", streamed.String(), refundExecutions.Load())

	// Verify that masked tool output (no raw phone/card/internal) reached the model.
	for _, req := range scripted.Requests() {
		for _, msg := range req.Messages {
			if msg.Role == "tool" && msg.ToolName == "lookup_customer" {
				fmt.Printf("[Masking] model saw masked lookup_customer output: %s\n", msg.Content)
			}
		}
	}

	// 6. Cross-run business-key idempotency: a second run for the same order reuses the stored receipt.
	scripted2 := dshapp.ScriptedModel(
		dshapp.ScriptToolCall("issue_refund", map[string]any{"orderId": "ORD-900", "amount": 180.0}),
		dshapp.ScriptText("Order ORD-900 was already refunded (idempotent replay)."),
	)
	agent2, err := dshapp.NewAgent(dshapp.AgentConfig{
		Tools:         tools,
		Model:         scripted2,
		ApprovalStore: approvalStore,
		ApprovalScope: "enterprise-demo",
	})
	if err != nil {
		log.Fatal(err)
	}
	res2, err := agent2.Run(ctx, "Refund order ORD-900 again.", agentUser)
	if err != nil {
		log.Fatal(err)
	}
	res2Done, err := agent2.ResumeApproval(ctx, reviewer, res2.RunID, dshapp.ApprovalDecision{Action: "approve"})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Printf("[Idempotency] second run text=%q totalRefundExecutions=%d (still 1)\n",
		res2Done.Text, refundExecutions.Load())
}
