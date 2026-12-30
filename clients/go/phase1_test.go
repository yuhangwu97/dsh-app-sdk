package dshapp_test

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	dshapp "github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

func TestAgentRunStreamOpenAIAndDeepSeekSSE(t *testing.T) {
	ctx := context.Background()
	who := dshapp.Principal{Tenant: "acme", User: "alice"}

	pingTool, err := dshapp.NewTool(dshapp.ToolSpec{
		Name:        "ping",
		Description: "echoes message",
		Parameters: map[string]any{
			"type":       "object",
			"properties": map[string]any{"msg": map[string]any{"type": "string"}},
			"required":   []string{"msg"},
		},
		Authorize: func(context.Context, dshapp.Principal, map[string]any) (bool, error) { return true, nil },
		Execute:   func(_ context.Context, _ dshapp.ToolContext, args map[string]any) (any, error) { return args, nil },
	})
	if err != nil {
		t.Fatalf("NewTool failed: %v", err)
	}

	// 1. OpenAI SSE mock server with streamed tool_calls chunks and streamed text deltas.
	var oaiTurn atomic.Int32
	oaiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatalf("decode req: %v", err)
		}
		if body["stream"] != true {
			t.Errorf("expected stream=true, got %v", body["stream"])
		}
		w.Header().Set("Content-Type", "text/event-stream")
		flusher, _ := w.(http.Flusher)
		writeChunk := func(payload string) {
			_, _ = fmt.Fprintf(w, "data: %s\n\n", payload)
			if flusher != nil {
				flusher.Flush()
			}
		}

		if oaiTurn.Add(1) == 1 {
			writeChunk(`{"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_oai_stream_1","type":"function","function":{"name":"ping","arguments":"{\"msg\":"}}]}}]}`)
			writeChunk(`{"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"hello\"}"}}]},"finish_reason":"tool_calls"}]}`)
			writeChunk(`{"model":"gpt-4o-mini","choices":[],"usage":{"prompt_tokens":12,"completion_tokens":8,"total_tokens":20}}`)
			writeChunk("[DONE]")
			return
		}
		writeChunk(`{"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":"Hello "}}]}`)
		writeChunk(`{"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":"world!"},"finish_reason":"stop"}]}`)
		writeChunk(`{"model":"gpt-4o-mini","choices":[],"usage":{"prompt_tokens":25,"completion_tokens":5,"total_tokens":30}}`)
		writeChunk("[DONE]")
	}))
	defer oaiSrv.Close()

	oaiAgent, err := dshapp.NewAgent(dshapp.AgentConfig{
		Tools: []*dshapp.Tool{pingTool},
		Model: dshapp.OpenAIModel{
			BaseURL:        oaiSrv.URL + "/v1",
			APIKey:         "test-key",
			Name:           "gpt-4o-mini",
			StrictReceipts: true,
		},
	})
	if err != nil {
		t.Fatalf("NewAgent(OpenAI) failed: %v", err)
	}

	var oaiEvents []dshapp.AgentEvent
	var oaiDeltas strings.Builder
	res, err := oaiAgent.RunStream(ctx, "say hello", who, func(ev dshapp.AgentEvent) {
		oaiEvents = append(oaiEvents, ev)
		if ev.Type == dshapp.AgentEventTextDelta {
			oaiDeltas.WriteString(ev.Delta)
		}
	})
	if err != nil {
		t.Fatalf("OpenAI RunStream failed: %v", err)
	}
	if res.Text != "Hello world!" || oaiDeltas.String() != "Hello world!" {
		t.Fatalf("unexpected OpenAI stream text=%q deltas=%q", res.Text, oaiDeltas.String())
	}
	if res.Provider != "openai" || res.ModelName != "gpt-4o-mini" || res.Usage == nil || res.Usage.TotalTokens != 50 {
		t.Fatalf("unexpected OpenAI stream result metadata: %+v", res)
	}
	assertEventSequence(t, oaiEvents, []string{
		"turn.start", "tool.start", "tool.finish", "turn.start", "text.delta", "text.delta", "run.finish",
	})

	// 2. DeepSeek Anthropic SSE mock server with content_block_delta / tool_use / message_delta.
	var dsTurn atomic.Int32
	dsSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["stream"] != true {
			t.Errorf("expected stream=true for DeepSeek")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if dsTurn.Add(1) == 1 {
			_, _ = fmt.Fprint(w, strings.Join([]string{
				`event: message_start`,
				`data: {"type":"message_start","message":{"model":"deepseek-v4-flash","usage":{"input_tokens":15,"cache_read_input_tokens":5}}}`,
				``,
				`event: content_block_start`,
				`data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"tu_stream_1","name":"ping","input":{}}}`,
				``,
				`event: content_block_delta`,
				`data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"msg\":"}}`,
				``,
				`event: content_block_delta`,
				`data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"\"ds\"}"}}`,
				``,
				`event: content_block_stop`,
				`data: {"type":"content_block_stop","index":0}`,
				``,
				`event: message_delta`,
				`data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":7}}`,
				``,
				`event: message_stop`,
				`data: {"type":"message_stop"}`,
				``,
				``,
			}, "\n"))
			return
		}
		_, _ = fmt.Fprint(w, strings.Join([]string{
			`event: message_start`,
			`data: {"type":"message_start","message":{"model":"deepseek-v4-flash","usage":{"input_tokens":20}}}`,
			``,
			`event: content_block_start`,
			`data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`,
			``,
			`event: content_block_delta`,
			`data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Deep"}}`,
			``,
			`event: content_block_delta`,
			`data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Seek!"}}`,
			``,
			`event: message_delta`,
			`data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":4}}`,
			``,
			`event: message_stop`,
			`data: {"type":"message_stop"}`,
			``,
			``,
		}, "\n"))
	}))
	defer dsSrv.Close()

	dsAgent, err := dshapp.NewAgent(dshapp.AgentConfig{
		Tools: []*dshapp.Tool{pingTool},
		Model: dshapp.DeepSeekModel{
			APIKey:         "ds-secret",
			Name:           "deepseek-v4-flash",
			BaseURL:        dsSrv.URL + "/anthropic",
			StrictReceipts: true,
		},
	})
	if err != nil {
		t.Fatalf("NewAgent(DeepSeek) failed: %v", err)
	}

	var dsDeltas strings.Builder
	dsRes, err := dsAgent.RunStream(ctx, "ping ds", who, func(ev dshapp.AgentEvent) {
		if ev.Type == dshapp.AgentEventTextDelta {
			dsDeltas.WriteString(ev.Delta)
		}
	})
	if err != nil {
		t.Fatalf("DeepSeek RunStream failed: %v", err)
	}
	if dsRes.Text != "DeepSeek!" || dsDeltas.String() != "DeepSeek!" {
		t.Fatalf("unexpected DeepSeek stream text=%q deltas=%q", dsRes.Text, dsDeltas.String())
	}
	if dsRes.Provider != "deepseek" || dsRes.Usage == nil || dsRes.Usage.InputTokens != 40 || dsRes.Usage.OutputTokens != 11 {
		t.Fatalf("unexpected DeepSeek stream result: %+v", dsRes)
	}
}

func TestMiddlewaresRunStateAndAllowlistEnforcement(t *testing.T) {
	ctx := context.Background()
	who := dshapp.Principal{Tenant: "acme", User: "alice"}

	const activeSkillKey = "activeSkill"

	activateSkill, _ := dshapp.NewTool(dshapp.ToolSpec{
		Name:        "activate_skill",
		Description: "Activates a skill for this run",
		Parameters: map[string]any{
			"type":       "object",
			"properties": map[string]any{"skill": map[string]any{"type": "string"}},
			"required":   []string{"skill"},
		},
		Authorize: func(context.Context, dshapp.Principal, map[string]any) (bool, error) { return true, nil },
		Execute: func(c context.Context, _ dshapp.ToolContext, args map[string]any) (any, error) {
			rs := dshapp.RunStateFromContext(c)
			rs.Set(activeSkillKey, args["skill"])
			return map[string]any{"activated": args["skill"]}, nil
		},
	})

	diagTool, _ := dshapp.NewTool(dshapp.ToolSpec{
		Name:        "run_diagnostics",
		Description: "Runs diagnostics",
		Authorize:   func(context.Context, dshapp.Principal, map[string]any) (bool, error) { return true, nil },
		Execute:     func(context.Context, dshapp.ToolContext, map[string]any) (any, error) { return map[string]any{"ok": true}, nil },
	})

	adminTool, _ := dshapp.NewTool(dshapp.ToolSpec{
		Name:        "admin_nuke",
		Description: "Dangerous admin tool",
		Authorize:   func(context.Context, dshapp.Principal, map[string]any) (bool, error) { return true, nil },
		Execute:     func(context.Context, dshapp.ToolContext, map[string]any) (any, error) { return map[string]any{"nuked": true}, nil },
	})

	var trace []string
	var traceMu sync.Mutex
	record := func(s string) {
		traceMu.Lock()
		defer traceMu.Unlock()
		trace = append(trace, s)
	}

	dynamicSkillMW := dshapp.AgentMiddleware{
		FilterTools: func(c context.Context, _ dshapp.Principal, tools []*dshapp.Tool) ([]*dshapp.Tool, error) {
			rs := dshapp.RunStateFromContext(c)
			skill, _ := rs.Get(activeSkillKey)
			out := make([]*dshapp.Tool, 0, len(tools))
			for _, tl := range tools {
				if tl.Name() == "activate_skill" || (skill == "diag" && tl.Name() == "run_diagnostics") {
					out = append(out, tl)
				}
			}
			return out, nil
		},
		WrapModelCall: func(c context.Context, req dshapp.ModelRequest, next dshapp.ModelCallFunc) (dshapp.ModelResponse, error) {
			record("model:outer:before")
			resp, err := next(c, req)
			record("model:outer:after")
			return resp, err
		},
		WrapToolCall: func(c context.Context, info dshapp.ToolCallInfo, next dshapp.ToolCallFunc) (any, error) {
			record("tool:outer:" + info.Tool.Name())
			return next(c, info)
		},
	}

	innerMW := dshapp.AgentMiddleware{
		WrapModelCall: func(c context.Context, req dshapp.ModelRequest, next dshapp.ModelCallFunc) (dshapp.ModelResponse, error) {
			record("model:inner:before")
			resp, err := next(c, req)
			record("model:inner:after")
			return resp, err
		},
		WrapToolCall: func(c context.Context, info dshapp.ToolCallInfo, next dshapp.ToolCallFunc) (any, error) {
			record("tool:inner:" + info.Tool.Name())
			return next(c, info)
		},
	}

	allowlistMW := dshapp.NewToolAllowlistMiddleware(func(_ context.Context, p dshapp.Principal) ([]string, bool, error) {
		if p.User == "alice" {
			return []string{"activate_skill", "run_diagnostics"}, true, nil
		}
		return nil, true, nil
	})

	model := dshapp.ScriptedModel(
		dshapp.ScriptFunc(func(_ context.Context, req dshapp.ModelRequest, _ int) (dshapp.ModelResponse, error) {
			// Turn 1: only activate_skill should be visible!
			if len(req.Tools) != 1 || req.Tools[0].Name != "activate_skill" {
				return dshapp.ModelResponse{}, fmt.Errorf("unexpected turn 1 tools: %+v", req.Tools)
			}
			return dshapp.ModelResponse{
				ToolCalls: []dshapp.ModelToolCall{{ID: "c1", Name: "activate_skill", Args: map[string]any{"skill": "diag"}}},
			}, nil
		}),
		dshapp.ScriptFunc(func(_ context.Context, req dshapp.ModelRequest, _ int) (dshapp.ModelResponse, error) {
			// Turn 2: RunState now has activeSkill=diag, so run_diagnostics is exposed too!
			if len(req.Tools) != 2 {
				return dshapp.ModelResponse{}, fmt.Errorf("unexpected turn 2 tools: %+v", req.Tools)
			}
			return dshapp.ModelResponse{
				ToolCalls: []dshapp.ModelToolCall{{ID: "c2", Name: "run_diagnostics", Args: map[string]any{}}},
			}, nil
		}),
		dshapp.ScriptText("Diagnostics passed."),
	)

	agent, err := dshapp.NewAgent(dshapp.AgentConfig{
		Tools:       []*dshapp.Tool{activateSkill, diagTool, adminTool},
		Model:       model,
		Middlewares: []dshapp.AgentMiddleware{dynamicSkillMW, innerMW, allowlistMW},
	})
	if err != nil {
		t.Fatalf("NewAgent failed: %v", err)
	}

	res, err := agent.Run(ctx, "diagnose issue", who)
	if err != nil || res.Text != "Diagnostics passed." {
		t.Fatalf("Agent.Run failed: res=%+v err=%v", res, err)
	}
	if !slices.Equal(res.ExecutedTools, []string{"activate_skill", "run_diagnostics"}) {
		t.Fatalf("unexpected executed tools: %v", res.ExecutedTools)
	}

	// Verify onion wrap ordering on first turn.
	wantPrefix := []string{"model:outer:before", "model:inner:before", "model:inner:after", "model:outer:after", "tool:outer:activate_skill", "tool:inner:activate_skill"}
	if len(trace) < len(wantPrefix) || !slices.Equal(trace[:len(wantPrefix)], wantPrefix) {
		t.Fatalf("unexpected middleware onion trace: %v", trace)
	}

	// Model attempting to call filtered-out tool MUST be rejected with DENIED!
	rogueModel := dshapp.ScriptedModel(dshapp.ScriptToolCall("admin_nuke", map[string]any{}))
	rogueAgent, err := dshapp.NewAgent(dshapp.AgentConfig{
		Tools:       []*dshapp.Tool{activateSkill, diagTool, adminTool},
		Model:       rogueModel,
		Middlewares: []dshapp.AgentMiddleware{allowlistMW},
	})
	if err != nil {
		t.Fatalf("NewAgent rogue failed: %v", err)
	}
	var rogueEvents []dshapp.AgentEvent
	_, err = rogueAgent.RunStream(ctx, "nuke it", who, func(ev dshapp.AgentEvent) {
		rogueEvents = append(rogueEvents, ev)
	})
	if !dshapp.HasErrorCode(err, dshapp.ErrDenied) {
		t.Fatalf("expected DENIED calling filtered-out tool, got %v", err)
	}
	if len(rogueEvents) == 0 || rogueEvents[len(rogueEvents)-1].Type != dshapp.AgentEventToolError || rogueEvents[len(rogueEvents)-1].ErrorCode != dshapp.ErrDenied {
		t.Fatalf("expected tool.error DENIED event, got %+v", rogueEvents)
	}

	// Concurrent RunState isolation check.
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			m := dshapp.ScriptedModel(
				dshapp.ScriptToolCall("activate_skill", map[string]any{"skill": "diag"}),
				dshapp.ScriptToolCall("run_diagnostics", map[string]any{}),
				dshapp.ScriptText("ok"),
			)
			ag, _ := dshapp.NewAgent(dshapp.AgentConfig{
				Tools:       []*dshapp.Tool{activateSkill, diagTool},
				Model:       m,
				Middlewares: []dshapp.AgentMiddleware{dynamicSkillMW},
			})
			r, err := ag.Run(ctx, "run", who)
			if err != nil || r.Text != "ok" {
				t.Errorf("concurrent run failed: %+v, %v", r, err)
			}
		}()
	}
	wg.Wait()
}

func TestFailoverModelTimeoutAndCircuitBreaker(t *testing.T) {
	ctx := context.Background()
	who := dshapp.Principal{Tenant: "acme", User: "alice"}

	var slowCalls atomic.Int32
	slowPrimary := funcModel(func(c context.Context, _ dshapp.ModelRequest) (dshapp.ModelResponse, error) {
		slowCalls.Add(1)
		select {
		case <-time.After(150 * time.Millisecond):
			return dshapp.ModelResponse{Text: "too late"}, nil
		case <-c.Done():
			return dshapp.ModelResponse{}, dshapp.NewAppError(dshapp.ErrModelUnavailable)
		}
	})

	var backupCalls atomic.Int32
	backup := funcModel(func(_ context.Context, _ dshapp.ModelRequest) (dshapp.ModelResponse, error) {
		n := backupCalls.Add(1)
		return dshapp.ModelResponse{
			Text:  fmt.Sprintf("backup-%d", n),
			Usage: &dshapp.Usage{InputTokens: 10, OutputTokens: 5, TotalTokens: 15},
		}, nil
	})

	fm, err := dshapp.NewFailoverModel([]dshapp.FailoverCandidate{
		{Provider: "openai", ModelName: "gpt-4o", Model: slowPrimary, CircuitKey: "primary"},
		{Provider: "deepseek", ModelName: "deepseek-v4-flash", Model: backup, CircuitKey: "backup"},
	}, dshapp.FailoverOptions{
		AttemptTimeout:  25 * time.Millisecond,
		CircuitCooldown: 200 * time.Millisecond,
	})
	if err != nil {
		t.Fatalf("NewFailoverModel failed: %v", err)
	}

	ag, err := dshapp.NewAgent(dshapp.AgentConfig{Model: fm})
	if err != nil {
		t.Fatalf("NewAgent failed: %v", err)
	}

	// Call 1: primary times out -> circuit opens -> backup succeeds.
	var deltas strings.Builder
	res1, err := ag.RunStream(ctx, "hello 1", who, func(ev dshapp.AgentEvent) {
		if ev.Type == dshapp.AgentEventTextDelta {
			deltas.WriteString(ev.Delta)
		}
	})
	if err != nil || res1.Text != "backup-1" || deltas.String() != "backup-1" {
		t.Fatalf("expected backup-1, got res=%+v deltas=%q err=%v", res1, deltas.String(), err)
	}
	if res1.Provider != "deepseek" || res1.ModelName != "deepseek-v4-flash" {
		t.Fatalf("expected backup provider/model on AgentResult, got %+v", res1)
	}
	if slowCalls.Load() != 1 || backupCalls.Load() != 1 {
		t.Fatalf("unexpected call counts: slow=%d backup=%d", slowCalls.Load(), backupCalls.Load())
	}

	// Call 2 (within cooldown): primary is skipped completely because circuit is open!
	res2, err := ag.Run(ctx, "hello 2", who)
	if err != nil || res2.Text != "backup-2" {
		t.Fatalf("expected backup-2, got res=%+v err=%v", res2, err)
	}
	if slowCalls.Load() != 1 || backupCalls.Load() != 2 {
		t.Fatalf("expected primary skipped while circuit open, got slow=%d backup=%d", slowCalls.Load(), backupCalls.Load())
	}

	// Wait for cooldown to expire, then verify half-open probe attempts primary again.
	time.Sleep(220 * time.Millisecond)
	_, err = ag.Run(ctx, "hello 3", who)
	if err != nil {
		t.Fatalf("call 3 failed: %v", err)
	}
	if slowCalls.Load() != 2 {
		t.Fatalf("expected half-open probe on primary after cooldown, slowCalls=%d", slowCalls.Load())
	}
}

func TestValidateWriteToolsAndHITLApprovalLifecycle(t *testing.T) {
	ctx := context.Background()
	owner := dshapp.Principal{Tenant: "acme", User: "alice"}
	reviewer := dshapp.Principal{Tenant: "acme", User: "mgr-bob"}
	otherTenantRev := dshapp.Principal{Tenant: "globex", User: "mgr-eve"}

	// 1. ValidateWriteTools static guard.
	unguardedWrite, err := dshapp.NewTool(dshapp.ToolSpec{
		Name:        "unguarded_write",
		Description: "Write tool without approval",
		Write:       true,
		Authorize:   func(context.Context, dshapp.Principal, map[string]any) (bool, error) { return true, nil },
		Execute:     func(context.Context, dshapp.ToolContext, map[string]any) (any, error) { return map[string]any{"ok": true}, nil },
	})
	if err != nil {
		t.Fatalf("NewTool failed: %v", err)
	}
	if err := dshapp.ValidateWriteTools([]*dshapp.Tool{unguardedWrite}); !dshapp.HasErrorCode(err, dshapp.ErrInvalidInput) {
		t.Fatalf("expected INVALID_INPUT from ValidateWriteTools, got %v", err)
	}
	if _, err := dshapp.NewAgent(dshapp.AgentConfig{
		Tools: []*dshapp.Tool{unguardedWrite},
		Model: dshapp.ScriptedModel(dshapp.ScriptText("hi")),
	}); !dshapp.HasErrorCode(err, dshapp.ErrInvalidInput) {
		t.Fatalf("expected NewAgent to reject unguarded write tool, got %v", err)
	}

	// 2. Approval-gated write tool with IdempotencyKey + Reconcile.
	store := dshapp.NewMemoryCheckpointStore("acme")
	var execCount atomic.Int32
	var lastIdemKey string
	var shouldFailExec atomic.Bool
	var reconciled atomic.Bool

	refundTool, err := dshapp.NewTool(dshapp.ToolSpec{
		Name:        "issue_refund",
		Description: "Issues a refund for an order",
		Write:       true,
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"orderId": map[string]any{"type": "string"},
				"amount":  map[string]any{"type": "integer"},
			},
			"required": []string{"orderId", "amount"},
		},
		Authorize: func(_ context.Context, p dshapp.Principal, _ map[string]any) (bool, error) {
			return p.Tenant == "acme", nil
		},
		Approval: &dshapp.ToolApproval{
			Write: true,
			Required: func(_ context.Context, _ dshapp.Principal, args map[string]any) (bool, error) {
				amt, _ := args["amount"].(int64)
				return amt >= 100, nil
			},
			Summary: func(args map[string]any) string {
				return fmt.Sprintf("Refund %v for order %v", args["amount"], args["orderId"])
			},
			Reviewer: func(_ context.Context, rev dshapp.Principal, _ dshapp.Principal, _ map[string]any) (bool, error) {
				return rev.User == "mgr-bob", nil
			},
			IdempotencyKey: func(_ dshapp.Principal, args map[string]any) (string, error) {
				return fmt.Sprintf("refund:%v:%v", args["orderId"], args["amount"]), nil
			},
			Reconcile: func(_ context.Context, key string) (any, bool, error) {
				if !reconciled.Load() {
					return nil, false, nil
				}
				return map[string]any{"orderId": "ORD-1", "refunded": true, "reconciled": true, "key": key}, true, nil
			},
		},
		Execute: func(_ context.Context, tc dshapp.ToolContext, args map[string]any) (any, error) {
			lastIdemKey = tc.IdempotencyKey
			execCount.Add(1)
			if shouldFailExec.Load() {
				return nil, errors.New("network timeout")
			}
			return map[string]any{"orderId": args["orderId"], "refunded": true, "key": tc.IdempotencyKey}, nil
		},
	})
	if err != nil {
		t.Fatalf("NewTool(refundTool) failed: %v", err)
	}
	if err := dshapp.ValidateWriteTools([]*dshapp.Tool{refundTool}); err != nil {
		t.Fatalf("ValidateWriteTools failed for guarded write tool: %v", err)
	}

	// Low amount (<100) executes directly without suspending.
	lowModel := dshapp.ScriptedModel(
		dshapp.ScriptToolCall("issue_refund", map[string]any{"orderId": "ORD-LOW", "amount": 20}),
		dshapp.ScriptText("Low refund completed."),
	)
	agent, err := dshapp.NewAgent(dshapp.AgentConfig{
		Tools:         []*dshapp.Tool{refundTool},
		Model:         lowModel,
		ApprovalStore: store,
		ApprovalScope: "support-desk",
	})
	if err != nil {
		t.Fatalf("NewAgent failed: %v", err)
	}
	lowRes, err := agent.Run(ctx, "refund 20", owner)
	if err != nil || lowRes.Status != "completed" || execCount.Load() != 1 {
		t.Fatalf("low-amount run failed: res=%+v err=%v exec=%d", lowRes, err, execCount.Load())
	}
	if !strings.HasPrefix(lastIdemKey, "biz:") {
		t.Fatalf("expected biz: idempotency key in ToolContext, got %q", lastIdemKey)
	}

	// High amount (>=100) suspends without executing!
	execCount.Store(0)
	highModel := dshapp.ScriptedModel(
		dshapp.ScriptToolCall("issue_refund", map[string]any{"orderId": "ORD-99", "amount": 500}),
		dshapp.ScriptText("Refund ORD-99 approved and issued."),
	)
	hitlAgent, err := dshapp.NewAgent(dshapp.AgentConfig{
		Tools:         []*dshapp.Tool{refundTool},
		Model:         highModel,
		ApprovalStore: store,
		ApprovalScope: "support-desk",
	})
	if err != nil {
		t.Fatalf("NewAgent(hitl) failed: %v", err)
	}

	var interruptEvents []dshapp.AgentEvent
	suspRes, err := hitlAgent.RunStream(ctx, "refund 500 on ORD-99", owner, func(ev dshapp.AgentEvent) {
		if ev.Type == dshapp.AgentEventInterrupt {
			interruptEvents = append(interruptEvents, ev)
		}
	})
	if err != nil {
		t.Fatalf("RunStream suspend failed: %v", err)
	}
	if suspRes.Status != "pending_approval" || suspRes.RunID == "" || suspRes.PendingApproval == nil {
		t.Fatalf("expected pending_approval result, got %+v", suspRes)
	}
	if execCount.Load() != 0 {
		t.Fatalf("tool must not execute before approval, execCount=%d", execCount.Load())
	}
	if len(interruptEvents) != 1 || interruptEvents[0].Approval == nil || interruptEvents[0].Approval.Summary != "Refund 500 for order ORD-99" {
		t.Fatalf("unexpected interrupt event: %+v", interruptEvents)
	}

	// SoD check: owner cannot self-approve!
	if _, err := hitlAgent.ResumeApproval(ctx, owner, suspRes.RunID, dshapp.ApprovalDecision{Action: "approve"}); !dshapp.HasErrorCode(err, dshapp.ErrDenied) {
		t.Fatalf("expected DENIED for self-approval, got %v", err)
	}
	// Cross-tenant reviewer rejected.
	if _, err := hitlAgent.ResumeApproval(ctx, otherTenantRev, suspRes.RunID, dshapp.ApprovalDecision{Action: "approve"}); !dshapp.HasErrorCode(err, dshapp.ErrDenied) {
		t.Fatalf("expected DENIED for cross-tenant reviewer, got %v", err)
	}
	// Unauthorized reviewer predicate rejected.
	if _, err := hitlAgent.ResumeApproval(ctx, dshapp.Principal{Tenant: "acme", User: "other-user"}, suspRes.RunID, dshapp.ApprovalDecision{Action: "approve"}); !dshapp.HasErrorCode(err, dshapp.ErrDenied) {
		t.Fatalf("expected DENIED for unauthorized reviewer, got %v", err)
	}

	// Approve -> executes tool once and finishes loop!
	resumed, err := hitlAgent.ResumeApproval(ctx, reviewer, suspRes.RunID, dshapp.ApprovalDecision{Action: "approve"})
	if err != nil {
		t.Fatalf("ResumeApproval approve failed: %v", err)
	}
	if resumed.Status != "completed" || resumed.Text != "Refund ORD-99 approved and issued." || execCount.Load() != 1 {
		t.Fatalf("unexpected resumed result: %+v execCount=%d", resumed, execCount.Load())
	}

	// Double-approve on completed run fails with REVISION_CONFLICT!
	if _, err := hitlAgent.ResumeApproval(ctx, reviewer, suspRes.RunID, dshapp.ApprovalDecision{Action: "approve"}); !dshapp.HasErrorCode(err, dshapp.ErrRevisionConflict) {
		t.Fatalf("expected REVISION_CONFLICT on second approve, got %v", err)
	}

	// Cross-run business-key idempotency: second run targeting same order+amount replays completed receipt!
	highModel2 := dshapp.ScriptedModel(
		dshapp.ScriptToolCall("issue_refund", map[string]any{"orderId": "ORD-99", "amount": 500}),
		dshapp.ScriptText("Replayed ORD-99 receipt."),
	)
	hitlAgent2, _ := dshapp.NewAgent(dshapp.AgentConfig{
		Tools:         []*dshapp.Tool{refundTool},
		Model:         highModel2,
		ApprovalStore: store,
		ApprovalScope: "support-desk",
	})
	susp2, err := hitlAgent2.Run(ctx, "refund 500 on ORD-99 again", owner)
	if err != nil || susp2.Status != "pending_approval" {
		t.Fatalf("second run suspend failed: %+v, %v", susp2, err)
	}
	resumed2, err := hitlAgent2.ResumeApproval(ctx, reviewer, susp2.RunID, dshapp.ApprovalDecision{Action: "approve"})
	if err != nil || resumed2.Status != "completed" || resumed2.Text != "Replayed ORD-99 receipt." {
		t.Fatalf("second run resume failed: %+v, %v", resumed2, err)
	}
	if execCount.Load() != 1 {
		t.Fatalf("expected duplicate write prevented via cross-run business key, execCount=%d", execCount.Load())
	}

	// Reject flow.
	rejectModel := dshapp.ScriptedModel(
		dshapp.ScriptToolCall("issue_refund", map[string]any{"orderId": "ORD-REJ", "amount": 600}),
		dshapp.ScriptText("should not run"),
	)
	rejectAgent, _ := dshapp.NewAgent(dshapp.AgentConfig{
		Tools:         []*dshapp.Tool{refundTool},
		Model:         rejectModel,
		ApprovalStore: store,
		ApprovalScope: "support-desk",
	})
	suspRej, err := rejectAgent.Run(ctx, "refund 600", owner)
	if err != nil || suspRej.Status != "pending_approval" {
		t.Fatalf("reject run suspend failed: %+v, %v", suspRej, err)
	}
	rejRes, err := rejectAgent.ResumeApproval(ctx, reviewer, suspRej.RunID, dshapp.ApprovalDecision{Action: "reject", Reason: "suspicious"})
	if err != nil || rejRes.Status != "rejected" || execCount.Load() != 1 {
		t.Fatalf("expected rejected status without executing, got %+v err=%v exec=%d", rejRes, err, execCount.Load())
	}

	// Uncertain error -> stays running -> Reconcile resolves!
	shouldFailExec.Store(true)
	recModel := dshapp.ScriptedModel(
		dshapp.ScriptToolCall("issue_refund", map[string]any{"orderId": "ORD-REC", "amount": 700}),
		dshapp.ScriptText("Reconciled ORD-REC!"),
	)
	recAgent, _ := dshapp.NewAgent(dshapp.AgentConfig{
		Tools:         []*dshapp.Tool{refundTool},
		Model:         recModel,
		ApprovalStore: store,
		ApprovalScope: "support-desk",
	})
	suspRec, err := recAgent.Run(ctx, "refund 700", owner)
	if err != nil {
		t.Fatalf("reconcile run suspend failed: %v", err)
	}
	failRes, err := recAgent.ResumeApproval(ctx, reviewer, suspRec.RunID, dshapp.ApprovalDecision{Action: "approve"})
	if err == nil || failRes.Status != "running" {
		t.Fatalf("expected error with running status for reconcile-enabled tool, got res=%+v err=%v", failRes, err)
	}
	// Reconcile while still uncertain returns running, nil.
	stillRunning, err := recAgent.ResumeApproval(ctx, reviewer, suspRec.RunID, dshapp.ApprovalDecision{Action: "reconcile"})
	if err != nil || stillRunning.Status != "running" {
		t.Fatalf("expected running while receipt uncertain, got %+v, %v", stillRunning, err)
	}
	// Once downstream confirms receipt, reconcile completes the run!
	reconciled.Store(true)
	recDone, err := recAgent.ResumeApproval(ctx, reviewer, suspRec.RunID, dshapp.ApprovalDecision{Action: "reconcile"})
	if err != nil || recDone.Status != "completed" || recDone.Text != "Reconciled ORD-REC!" {
		t.Fatalf("expected reconciled completion, got %+v, %v", recDone, err)
	}
}

func TestSQLCheckpointStorePostgresAndSQLiteCAS(t *testing.T) {
	ctx := context.Background()

	// Schema & SQL injection guard checks.
	if got := dshapp.SQLCheckpointSchema(""); !strings.Contains(got, "CREATE TABLE IF NOT EXISTS dsh_checkpoints") {
		t.Fatalf("unexpected default schema: %q", got)
	}
	if got := dshapp.SQLCheckpointSchema("checkpoints; DROP TABLE users;--"); got != "" {
		t.Fatalf("expected empty schema for malicious table name, got %q", got)
	}
	db := sql.OpenDB(newMemSQLConnector())
	defer db.Close()

	if _, err := dshapp.NewSQLCheckpointStore(db, dshapp.WithSQLTable("bad table!")); !dshapp.HasErrorCode(err, dshapp.ErrInvalidInput) {
		t.Fatalf("expected INVALID_INPUT for bad table name, got %v", err)
	}
	if _, err := dshapp.NewSQLCheckpointStore(db, dshapp.WithSQLDialect("mysql")); !dshapp.HasErrorCode(err, dshapp.ErrInvalidInput) {
		t.Fatalf("expected INVALID_INPUT for unsupported dialect, got %v", err)
	}

	for _, dialect := range []dshapp.SQLDialect{dshapp.SQLDialectPostgres, dshapp.SQLDialectSQLite} {
		t.Run(string(dialect), func(t *testing.T) {
			memDB := sql.OpenDB(newMemSQLConnector())
			defer memDB.Close()

			store, err := dshapp.NewSQLCheckpointStore(
				memDB,
				dshapp.WithSQLDialect(dialect),
				dshapp.WithSQLTable("custom_checkpoints"),
				dshapp.WithSQLTenant("acme"),
			)
			if err != nil {
				t.Fatalf("NewSQLCheckpointStore failed: %v", err)
			}
			if store.Tenant() != "acme" {
				t.Fatalf("expected tenant acme, got %q", store.Tenant())
			}

			// Absent key.
			if _, ok, err := store.Read(ctx, "k1"); err != nil || ok {
				t.Fatalf("expected absent key, got ok=%v err=%v", ok, err)
			}

			// Insert with expected=nil.
			swapped, err := store.CompareAndSwap(ctx, "k1", nil, `{"v":1}`)
			if err != nil || !swapped {
				t.Fatalf("initial insert CAS failed: swapped=%v err=%v", swapped, err)
			}
			// Second insert with expected=nil must fail.
			swapped, err = store.CompareAndSwap(ctx, "k1", nil, `{"v":2}`)
			if err != nil || swapped {
				t.Fatalf("expected false on duplicate insert CAS, got swapped=%v err=%v", swapped, err)
			}

			cur, ok, err := store.Read(ctx, "k1")
			if err != nil || !ok || cur != `{"v":1}` {
				t.Fatalf("Read failed: cur=%q ok=%v err=%v", cur, ok, err)
			}

			// Concurrent CAS race: only 1 of 10 goroutines updating from {"v":1} can win!
			var wins atomic.Int32
			var wg sync.WaitGroup
			for i := 0; i < 10; i++ {
				wg.Add(1)
				go func(i int) {
					defer wg.Done()
					expected := `{"v":1}`
					ok, err := store.CompareAndSwap(ctx, "k1", &expected, fmt.Sprintf(`{"v":%d}`, i+10))
					if err != nil {
						t.Errorf("concurrent CAS error: %v", err)
						return
					}
					if ok {
						wins.Add(1)
					}
				}(i)
			}
			wg.Wait()
			if wins.Load() != 1 {
				t.Fatalf("expected exactly 1 CAS winner, got %d", wins.Load())
			}

			// Integrate SQLCheckpointStore directly with DurableWorkflow!
			wfBase, err := dshapp.NewDurableWorkflow(dshapp.DurableOptions{
				Name:    "sql-flow",
				Version: "v1",
				Store:   store,
				Authorize: func(_ context.Context, access dshapp.DurableAccess) (bool, error) {
					return access.Owner.Tenant == "acme", nil
				},
			})
			if err != nil {
				t.Fatalf("NewDurableWorkflow failed: %v", err)
			}
			wf := wfBase.Step("s1", func(_ context.Context, val any, _ dshapp.DurableContext) (any, error) {
				return val, nil
			})
			prog, err := wf.Start(ctx, "sql-run-1", map[string]any{"ok": true}, dshapp.Principal{Tenant: "acme", User: "alice"})
			if err != nil || prog.Status != "completed" {
				t.Fatalf("DurableWorkflow on SQLCheckpointStore failed: %+v, %v", prog, err)
			}
		})
	}
}

type funcModel func(context.Context, dshapp.ModelRequest) (dshapp.ModelResponse, error)

func (f funcModel) Generate(ctx context.Context, req dshapp.ModelRequest) (dshapp.ModelResponse, error) {
	return f(ctx, req)
}

func assertEventSequence(t *testing.T, events []dshapp.AgentEvent, wantTypes []string) {
	t.Helper()
	got := make([]string, len(events))
	for i, ev := range events {
		got[i] = ev.Type
	}
	if !slices.Equal(got, wantTypes) {
		t.Fatalf("unexpected event sequence:\n got: %v\nwant: %v", got, wantTypes)
	}
}

// --- Minimal stdlib database/sql/driver in-memory test double ---

type memSQLRow struct {
	value    string
	revision int64
}

type memSQLConnector struct {
	mu   sync.Mutex
	rows map[string]memSQLRow
}

func newMemSQLConnector() *memSQLConnector {
	return &memSQLConnector{rows: make(map[string]memSQLRow)}
}

func (c *memSQLConnector) Connect(context.Context) (driver.Conn, error) {
	return &memSQLConn{store: c}, nil
}

func (c *memSQLConnector) Driver() driver.Driver { return nil }

type memSQLConn struct {
	store *memSQLConnector
	inTx  bool
}

func (c *memSQLConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("unused") }
func (c *memSQLConn) Close() error                        { return nil }
func (c *memSQLConn) Begin() (driver.Tx, error)           { return c.BeginTx(context.Background(), driver.TxOptions{}) }
func (c *memSQLConn) BeginTx(context.Context, driver.TxOptions) (driver.Tx, error) {
	c.inTx = true
	return &memSQLTx{conn: c}, nil
}

func (c *memSQLConn) QueryContext(_ context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	c.store.mu.Lock()
	defer c.store.mu.Unlock()
	key := args[0].Value.(string)
	row, ok := c.store.rows[key]
	if !ok {
		if strings.Contains(query, "value, revision") {
			return &memSQLRows{cols: []string{"value", "revision"}}, nil
		}
		return &memSQLRows{cols: []string{"value"}}, nil
	}
	if strings.Contains(query, "value, revision") {
		return &memSQLRows{
			cols: []string{"value", "revision"},
			data: [][]driver.Value{{row.value, row.revision}},
		}, nil
	}
	return &memSQLRows{
		cols: []string{"value"},
		data: [][]driver.Value{{row.value}},
	}, nil
}

func (c *memSQLConn) ExecContext(_ context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	c.store.mu.Lock()
	defer c.store.mu.Unlock()

	if strings.HasPrefix(query, "INSERT INTO ") {
		key := args[0].Value.(string)
		val := args[1].Value.(string)
		if _, exists := c.store.rows[key]; exists {
			return driver.RowsAffected(0), nil
		}
		c.store.rows[key] = memSQLRow{value: val, revision: 1}
		return driver.RowsAffected(1), nil
	}
	if strings.HasPrefix(query, "UPDATE ") {
		val := args[0].Value.(string)
		nextRev := args[1].Value.(int64)
		key := args[2].Value.(string)
		expectedRev := args[3].Value.(int64)
		cur, exists := c.store.rows[key]
		if !exists || cur.revision != expectedRev {
			return driver.RowsAffected(0), nil
		}
		c.store.rows[key] = memSQLRow{value: val, revision: nextRev}
		return driver.RowsAffected(1), nil
	}
	return nil, fmt.Errorf("unsupported query: %s", query)
}

type memSQLTx struct{ conn *memSQLConn }

func (t *memSQLTx) Commit() error   { t.conn.inTx = false; return nil }
func (t *memSQLTx) Rollback() error { t.conn.inTx = false; return nil }

type memSQLRows struct {
	cols []string
	data [][]driver.Value
	idx  int
}

func (r *memSQLRows) Columns() []string { return r.cols }
func (r *memSQLRows) Close() error      { return nil }
func (r *memSQLRows) Next(dest []driver.Value) error {
	if r.idx >= len(r.data) {
		return io.EOF
	}
	copy(dest, r.data[r.idx])
	r.idx++
	return nil
}
