// Command inprocess demonstrates the pure-Go, zero-gateway in-process Agent SDK:
// NewTool, NewAgent with ScriptedModel, MarkdownKnowledge + AskKnowledge, and
// NewDurableWorkflow with approval gates and receipt reconciliation.
//
// Run from clients/go with zero external services or API keys:
//
//	go run ./examples/inprocess
package main

import (
	"context"
	"fmt"
	"log"
	"time"

	dshapp "github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

func main() {
	ctx := context.Background()
	customer := dshapp.Principal{Tenant: "acme", User: "alice"}
	manager := dshapp.Principal{Tenant: "acme", User: "mgr-1"}

	// 1. Define a host-owned, schema-validated, authorized business tool.
	lookupOrder, err := dshapp.NewTool(dshapp.ToolSpec{
		Name:        "lookup_order",
		Description: "Looks up delivery details for a customer's order",
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"orderId": map[string]any{"type": "string", "description": "Order identifier"},
			},
			"required":             []string{"orderId"},
			"additionalProperties": false,
		},
		Authorize: func(_ context.Context, p dshapp.Principal, args map[string]any) (bool, error) {
			return p.Tenant == "acme" && p.User == "alice" && args["orderId"] == "A41", nil
		},
		Execute: func(_ context.Context, tc dshapp.ToolContext, args map[string]any) (any, error) {
			return map[string]any{
				"orderId":  args["orderId"],
				"tenant":   tc.Principal.Tenant,
				"daysLeft": 12,
			}, nil
		},
	})
	if err != nil {
		log.Fatal(err)
	}

	// 2. Run an in-process Agent with zero Node.js gateway using ScriptedModel.
	agent, err := dshapp.NewAgent(dshapp.AgentConfig{
		Tools:         []*dshapp.Tool{lookupOrder},
		RequiredTools: []string{"lookup_order"},
		Skills: []dshapp.Skill{
			{
				Name:         "returns-support",
				Description:  "Verify order details before quoting return windows.",
				Instructions: "Always call lookup_order before answering return eligibility questions.",
			},
		},
		Model: dshapp.ScriptedModel(
			dshapp.ScriptToolCall("lookup_order", map[string]any{"orderId": "A41"}),
			dshapp.ScriptText("Order A41 has 12 days remaining in its return window."),
		),
		MaxModelCalls: 4,
		Timeout:       5 * time.Second,
	})
	if err != nil {
		log.Fatal(err)
	}

	runRes, err := agent.Run(ctx, "How many days do I have left to return order A41?", customer)
	if err != nil {
		log.Fatal(err)
	}
	fmt.Printf("[Agent] %s (receipts=%v, modelCalls=%d)\n", runRes.Text, runRes.Receipts, runRes.ModelCalls)

	// 3. Index Markdown policy in-process and answer with verified citations + TOCTOU recheck.
	kb := dshapp.NewMarkdownKnowledge()
	if err := kb.Upsert(dshapp.MarkdownDocument{
		Tenant:   "acme",
		ID:       "returns-policy",
		Revision: "rev-1",
		Markdown: "# 售后政策\n## 退货期限\n未拆封商品支持签收后30天内申请退货退款。",
	}, ""); err != nil {
		log.Fatal(err)
	}

	qaAgent, err := dshapp.NewAgent(dshapp.AgentConfig{
		Model: dshapp.ScriptedModel(
			dshapp.ScriptText(`{"answer":"未拆封商品支持签收后30天内退货退款。","citations":[1]}`),
		),
	})
	if err != nil {
		log.Fatal(err)
	}

	answer, err := dshapp.AskKnowledge(ctx, dshapp.AskOptions{
		Agent:     qaAgent,
		Knowledge: kb,
		Query:     "退货期限",
		Question:  "未拆封商品多少天内可以退货？",
	}, customer)
	if err != nil {
		log.Fatal(err)
	}
	fmt.Printf("[Knowledge] %s (citations=%+v)\n", answer.Answer, answer.Citations)

	// 4. Run an in-process DurableWorkflow with an approval gate and deterministic idempotency key.
	store := dshapp.NewMemoryCheckpointStore("acme")
	baseFlow, err := dshapp.NewDurableWorkflow(dshapp.DurableOptions{
		Name:    "refund-approval",
		Version: "v1",
		Store:   store,
		Authorize: func(_ context.Context, access dshapp.DurableAccess) (bool, error) {
			return access.Owner.Tenant == "acme", nil
		},
	})
	if err != nil {
		log.Fatal(err)
	}

	flow := baseFlow.
		Step("prepare_refund", func(_ context.Context, val any, _ dshapp.DurableContext) (any, error) {
			req := val.(map[string]any)
			return map[string]any{"orderId": req["orderId"], "amount": req["amount"], "status": "prepared"}, nil
		}).
		Approval("manager_approval", func(_ context.Context, _ any, rev dshapp.DurableReviewAccess) (bool, error) {
			return rev.Reviewer.User == "mgr-1", nil
		}).
		Step("execute_refund", func(_ context.Context, val any, dc dshapp.DurableContext) (any, error) {
			req := val.(map[string]any)
			return map[string]any{
				"orderId":        req["orderId"],
				"amount":         req["amount"],
				"refunded":       true,
				"idempotencyKey": dc.IdempotencyKey[:16] + "...",
			}, nil
		})

	prog, err := flow.Start(ctx, "refund-A41", map[string]any{"orderId": "A41", "amount": 88}, customer)
	if err != nil {
		log.Fatal(err)
	}
	fmt.Printf("[Durable] after Start: step=%s status=%s\n", prog.Step, prog.Status)

	prog, err = flow.Review(ctx, "refund-A41", customer, dshapp.DurableReview{
		Step:     "manager_approval",
		Reviewer: manager,
		Decision: "approve",
	})
	if err != nil {
		log.Fatal(err)
	}
	finalState, err := flow.Result(ctx, "refund-A41", customer)
	if err != nil {
		log.Fatal(err)
	}
	fmt.Printf("[Durable] after Review: step=%s status=%s result=%v\n", prog.Step, prog.Status, finalState)
}
