package dshapp_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	dshapp "github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

func TestValidatePrincipalAndAppError(t *testing.T) {
	p, err := dshapp.ValidatePrincipal(dshapp.Principal{Tenant: "acme", User: "alice"})
	if err != nil || p.Tenant != "acme" || p.User != "alice" {
		t.Fatalf("expected valid principal, got %+v, %v", p, err)
	}

	invalid := []dshapp.Principal{
		{},
		{Tenant: "   ", User: "alice"},
		{Tenant: "acme", User: "\t\n"},
		{Tenant: "acme\x00", User: "alice"},
	}
	for _, tc := range invalid {
		if _, err := dshapp.ValidatePrincipal(tc); !dshapp.HasErrorCode(err, dshapp.ErrDenied) {
			t.Fatalf("expected DENIED for %+v, got %v", tc, err)
		}
	}

	appErr := dshapp.NewAppError(dshapp.ErrMissingReceipt, "lookup_order")
	if appErr.Error() != "MISSING_RECEIPT · lookup_order" {
		t.Fatalf("unexpected AppError string: %q", appErr.Error())
	}
	wrapped := fmt.Errorf("outer: %w", appErr)
	got, ok := dshapp.AsAppError(wrapped)
	if !ok || got.Code != dshapp.ErrMissingReceipt {
		t.Fatalf("AsAppError failed: %+v, %v", got, ok)
	}
}

func TestNewToolSchemaValidation(t *testing.T) {
	noopAuth := func(context.Context, dshapp.Principal, map[string]any) (bool, error) { return true, nil }
	noopExec := func(context.Context, dshapp.ToolContext, map[string]any) (any, error) {
		return map[string]any{"ok": true}, nil
	}

	// Valid bounded schema with scalar enum/const, nested object, and typed array.
	tool, err := dshapp.NewTool(dshapp.ToolSpec{
		Name:        "create_ticket",
		Description: "Creates a support ticket",
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"priority": map[string]any{"type": "string", "enum": []string{"low", "high"}},
				"version":  map[string]any{"type": "integer", "const": 1},
				"tags":     map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
				"meta": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"score": map[string]any{"type": "number"},
						"vip":   map[string]any{"type": "boolean"},
					},
					"required":             []string{"vip"},
					"additionalProperties": false,
				},
			},
			"required":             []string{"priority", "version"},
			"additionalProperties": false,
		},
		Authorize: noopAuth,
		Execute:   noopExec,
	})
	if err != nil {
		t.Fatalf("expected valid tool, got %v", err)
	}
	if tool.Name() != "create_ticket" || tool.Description() != "Creates a support ticket" {
		t.Fatalf("unexpected tool metadata")
	}

	// Reject invalid tool definitions.
	badSpecs := []struct {
		name string
		spec dshapp.ToolSpec
	}{
		{
			name: "bad tool name",
			spec: dshapp.ToolSpec{Name: "1bad", Description: "d", Authorize: noopAuth, Execute: noopExec},
		},
		{
			name: "open additionalProperties",
			spec: dshapp.ToolSpec{
				Name: "open_obj", Description: "d", Authorize: noopAuth, Execute: noopExec,
				Parameters: map[string]any{"type": "object", "properties": map[string]any{}, "additionalProperties": true},
			},
		},
		{
			name: "forbidden key",
			spec: dshapp.ToolSpec{
				Name: "proto_key", Description: "d", Authorize: noopAuth, Execute: noopExec,
				Parameters: map[string]any{"type": "object", "properties": map[string]any{"__proto__": map[string]any{"type": "string"}}},
			},
		},
		{
			name: "unsupported keyword",
			spec: dshapp.ToolSpec{
				Name: "anyof_schema", Description: "d", Authorize: noopAuth, Execute: noopExec,
				Parameters: map[string]any{"type": "object", "properties": map[string]any{"a": map[string]any{"type": "string", "anyOf": []any{}}}},
			},
		},
		{
			name: "untyped array",
			spec: dshapp.ToolSpec{
				Name: "untyped_arr", Description: "d", Authorize: noopAuth, Execute: noopExec,
				Parameters: map[string]any{"type": "object", "properties": map[string]any{"a": map[string]any{"type": "array"}}},
			},
		},
		{
			name: "depth limit exceeded",
			spec: dshapp.ToolSpec{
				Name: "deep_obj", Description: "d", Authorize: noopAuth, Execute: noopExec,
				Parameters: map[string]any{
					"type": "object",
					"properties": map[string]any{
						"l1": map[string]any{"type": "object", "properties": map[string]any{
							"l2": map[string]any{"type": "object", "properties": map[string]any{
								"l3": map[string]any{"type": "object", "properties": map[string]any{
									"l4": map[string]any{"type": "object", "properties": map[string]any{
										"l5": map[string]any{"type": "object", "properties": map[string]any{}},
									}},
								}},
							}},
						}},
					},
				},
			},
		},
	}
	for _, tc := range badSpecs {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := dshapp.NewTool(tc.spec); !dshapp.HasErrorCode(err, dshapp.ErrInvalidInput) {
				t.Fatalf("expected INVALID_INPUT for %s, got %v", tc.name, err)
			}
		})
	}
}

func TestToolInvokeSecurityAndTOCTOU(t *testing.T) {
	ctx := context.Background()
	who := dshapp.Principal{Tenant: "acme", User: "alice"}

	var executed atomic.Bool
	var failAfter atomic.Bool
	var checkCalls atomic.Int32

	tool, err := dshapp.NewTool(dshapp.ToolSpec{
		Name:        "lookup_order",
		Description: "Looks up an order",
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"orderId": map[string]any{"type": "string"},
				"limit":   map[string]any{"type": "integer"},
				"ratio":   map[string]any{"type": "number"},
			},
			"required": []string{"orderId"},
		},
		Authorize: func(_ context.Context, p dshapp.Principal, args map[string]any) (bool, error) {
			return p.User == "alice" && args["orderId"] != "secret-order", nil
		},
		Execute: func(_ context.Context, tc dshapp.ToolContext, args map[string]any) (any, error) {
			executed.Store(true)
			switch args["orderId"] {
			case "leak-err":
				return nil, errors.New("postgres://admin:supersecret@db/orders")
			case "huge":
				return map[string]any{"blob": strings.Repeat("x", 65_000)}, nil
			default:
				return map[string]any{"orderId": args["orderId"], "tenant": tc.Principal.Tenant}, nil
			}
		},
	})
	if err != nil {
		t.Fatalf("NewTool failed: %v", err)
	}

	// Happy path + verify CheckAccess called twice (before & after Execute).
	out, err := tool.Invoke(ctx, dshapp.ToolContext{
		Principal: who,
		CheckAccess: func(context.Context) error {
			checkCalls.Add(1)
			return nil
		},
	}, map[string]any{"orderId": "ORD-1", "limit": 5, "ratio": 0.5})
	if err != nil {
		t.Fatalf("Invoke failed: %v", err)
	}
	if !strings.Contains(out, `"ORD-1"`) || checkCalls.Load() != 2 {
		t.Fatalf("expected 2 TOCTOU checks and valid output, got checks=%d out=%s", checkCalls.Load(), out)
	}

	// Strict key rejection, bad integer, NaN number.
	badArgs := []map[string]any{
		{"orderId": "ORD-1", "extra": true},
		{"orderId": "ORD-1", "limit": 1.5},
		{"orderId": "ORD-1", "ratio": math.NaN()},
		{},
	}
	for _, a := range badArgs {
		if _, err := tool.Invoke(ctx, dshapp.ToolContext{Principal: who}, a); !dshapp.HasErrorCode(err, dshapp.ErrInvalidInput) {
			t.Fatalf("expected INVALID_INPUT for %+v, got %v", a, err)
		}
	}

	// Authorization denial.
	if _, err := tool.Invoke(ctx, dshapp.ToolContext{Principal: who}, map[string]any{"orderId": "secret-order"}); !dshapp.HasErrorCode(err, dshapp.ErrDenied) {
		t.Fatalf("expected DENIED, got %v", err)
	}

	// TOCTOU revocation BEFORE Execute prevents Execute from running.
	executed.Store(false)
	_, err = tool.Invoke(ctx, dshapp.ToolContext{
		Principal: who,
		CheckAccess: func(context.Context) error {
			return errors.New("session revoked with internal secret")
		},
	}, map[string]any{"orderId": "ORD-2"})
	if !dshapp.HasErrorCode(err, dshapp.ErrDenied) || executed.Load() || strings.Contains(err.Error(), "internal secret") {
		t.Fatalf("expected DENIED before Execute without leak, executed=%v err=%v", executed.Load(), err)
	}

	// TOCTOU revocation AFTER Execute suppresses output.
	checkCalls.Store(0)
	failAfter.Store(true)
	_, err = tool.Invoke(ctx, dshapp.ToolContext{
		Principal: who,
		CheckAccess: func(context.Context) error {
			if checkCalls.Add(1) == 2 && failAfter.Load() {
				return dshapp.NewAppError(dshapp.ErrDenied)
			}
			return nil
		},
	}, map[string]any{"orderId": "ORD-3"})
	if !dshapp.HasErrorCode(err, dshapp.ErrDenied) {
		t.Fatalf("expected post-Execute TOCTOU DENIED, got %v", err)
	}

	// Zero sensitive error leakage from Execute.
	_, err = tool.Invoke(ctx, dshapp.ToolContext{Principal: who}, map[string]any{"orderId": "leak-err"})
	if !dshapp.HasErrorCode(err, dshapp.ErrToolFailed) || strings.Contains(err.Error(), "supersecret") {
		t.Fatalf("expected safe TOOL_FAILED without leak, got %v", err)
	}

	// 64KB output cap.
	_, err = tool.Invoke(ctx, dshapp.ToolContext{Principal: who}, map[string]any{"orderId": "huge"})
	if !dshapp.HasErrorCode(err, dshapp.ErrInvalidOutput) {
		t.Fatalf("expected INVALID_OUTPUT for >64KB output, got %v", err)
	}
}

func TestAgentInProcessLoopSkillsReceiptsAndLimits(t *testing.T) {
	ctx := context.Background()
	who := dshapp.Principal{Tenant: "acme", User: "alice"}

	orderTool, err := dshapp.NewTool(dshapp.ToolSpec{
		Name:        "lookup_order",
		Description: "Looks up delivery date",
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"orderId": map[string]any{"type": "string"},
			},
			"required": []string{"orderId"},
		},
		Authorize: func(_ context.Context, p dshapp.Principal, _ map[string]any) (bool, error) {
			return p.Tenant == "acme", nil
		},
		Execute: func(_ context.Context, _ dshapp.ToolContext, args map[string]any) (any, error) {
			return map[string]any{"orderId": args["orderId"], "daysLeft": 12}, nil
		},
	})
	if err != nil {
		t.Fatalf("NewTool failed: %v", err)
	}

	cache1 := int64(4)
	cache2 := int64(6)
	model := dshapp.ScriptedModel(
		dshapp.ScriptStep{
			Tool:  "lookup_order",
			Args:  map[string]any{"orderId": "A41"},
			Usage: &dshapp.Usage{InputTokens: 20, OutputTokens: 10, TotalTokens: 30, CacheReadTokens: &cache1},
		},
		dshapp.ScriptStep{
			Text:  "Order A41 has 12 days remaining for return.",
			Usage: &dshapp.Usage{InputTokens: 35, OutputTokens: 15, TotalTokens: 50, CacheReadTokens: &cache2},
		},
	)

	var accessChecks atomic.Int32
	agent, err := dshapp.NewAgent(dshapp.AgentConfig{
		Tools:         []*dshapp.Tool{orderTool},
		RequiredTools: []string{"lookup_order"},
		Skills: []dshapp.Skill{
			{
				Name:         "returns-policy",
				Description:  "Check order delivery dates before answering.",
				Instructions: "Always call lookup_order before stating return eligibility.",
			},
		},
		Model:         model,
		MaxModelCalls: 4,
		Timeout:       5 * time.Second,
		CheckAccess: func(context.Context) error {
			accessChecks.Add(1)
			return nil
		},
	})
	if err != nil {
		t.Fatalf("NewAgent failed: %v", err)
	}

	res, err := agent.Run(ctx, "How many days left on A41?", who)
	if err != nil {
		t.Fatalf("Agent.Run failed: %v", err)
	}
	if res.Text != "Order A41 has 12 days remaining for return." {
		t.Fatalf("unexpected text: %q", res.Text)
	}
	if res.ModelCalls != 2 || len(res.Receipts) != 1 || res.Receipts[0] != "lookup_order" {
		t.Fatalf("unexpected result metadata: %+v", res)
	}
	if res.Usage == nil || res.Usage.TotalTokens != 80 || res.Usage.CacheReadTokens == nil || *res.Usage.CacheReadTokens != 10 {
		t.Fatalf("unexpected usage aggregation: %+v", res.Usage)
	}
	reqs := model.Requests()
	if len(reqs) != 2 || !strings.Contains(reqs[0].System, "## returns-policy") {
		t.Fatalf("expected skill instructions in system prompt, got %+v", reqs)
	}
	if accessChecks.Load() < 4 {
		t.Fatalf("expected multiple TOCTOU access checks, got %d", accessChecks.Load())
	}

	// Missing required receipt.
	missingModel := dshapp.ScriptedModel(dshapp.ScriptText("12 days left without calling tool"))
	missingAgent, _ := dshapp.NewAgent(dshapp.AgentConfig{
		Tools:         []*dshapp.Tool{orderTool},
		RequiredTools: []string{"lookup_order"},
		Model:         missingModel,
	})
	if _, err := missingAgent.Run(ctx, "How many days?", who); !dshapp.HasErrorCode(err, dshapp.ErrMissingReceipt) {
		t.Fatalf("expected MISSING_RECEIPT, got %v", err)
	}

	// Tool not in allowlist.
	rogueModel := dshapp.ScriptedModel(dshapp.ScriptToolCall("delete_database", map[string]any{}))
	rogueAgent, _ := dshapp.NewAgent(dshapp.AgentConfig{
		Tools: []*dshapp.Tool{orderTool},
		Model: rogueModel,
	})
	if _, err := rogueAgent.Run(ctx, "Drop everything", who); !dshapp.HasErrorCode(err, dshapp.ErrDenied) {
		t.Fatalf("expected DENIED for unlisted tool, got %v", err)
	}

	// MaxModelCalls enforcement.
	loopModel := dshapp.ScriptedModel(
		dshapp.ScriptToolCall("lookup_order", map[string]any{"orderId": "1"}),
		dshapp.ScriptToolCall("lookup_order", map[string]any{"orderId": "2"}),
		dshapp.ScriptText("done"),
	)
	limitAgent, _ := dshapp.NewAgent(dshapp.AgentConfig{
		Tools:         []*dshapp.Tool{orderTool},
		Model:         loopModel,
		MaxModelCalls: 2,
	})
	if _, err := limitAgent.Run(ctx, "Loop forever", who); !dshapp.HasErrorCode(err, dshapp.ErrModelLimit) {
		t.Fatalf("expected MODEL_LIMIT, got %v", err)
	}

	// Slash command rejected.
	if _, err := limitAgent.Run(ctx, " /help", who); !dshapp.HasErrorCode(err, dshapp.ErrInvalidInput) {
		t.Fatalf("expected INVALID_INPUT for slash command, got %v", err)
	}
}

func TestDeepSeekAndOpenAIModelsHTTP(t *testing.T) {
	ctx := context.Background()
	who := dshapp.Principal{Tenant: "acme", User: "bob"}

	// DeepSeek Anthropic-compatible mock server.
	var dsTurn atomic.Int32
	dsSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/anthropic/v1/messages" {
			t.Errorf("unexpected DeepSeek path: %s", r.URL.Path)
		}
		if r.Header.Get("x-api-key") != "ds-secret-key" || r.Header.Get("anthropic-version") != "2023-06-01" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if dsTurn.Add(1) == 1 {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"content": []map[string]any{
					{"type": "tool_use", "id": "tu_1", "name": "ping", "input": map[string]any{"msg": "hi"}},
				},
				"usage": map[string]any{"input_tokens": 12, "output_tokens": 6, "cache_read_input_tokens": 2},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"content": []map[string]any{{"type": "text", "text": "pong: hi"}},
			"usage":   map[string]any{"input_tokens": 20, "output_tokens": 4, "cache_read_input_tokens": 3},
		})
	}))
	defer dsSrv.Close()

	pingTool, _ := dshapp.NewTool(dshapp.ToolSpec{
		Name:        "ping",
		Description: "echoes message",
		Parameters:  map[string]any{"type": "object", "properties": map[string]any{"msg": map[string]any{"type": "string"}}, "required": []string{"msg"}},
		Authorize:   func(context.Context, dshapp.Principal, map[string]any) (bool, error) { return true, nil },
		Execute:     func(_ context.Context, _ dshapp.ToolContext, args map[string]any) (any, error) { return args, nil },
	})

	dsModel := dshapp.DeepSeekModel{
		APIKey:  "ds-secret-key",
		Name:    "deepseek-v4-flash",
		BaseURL: dsSrv.URL + "/anthropic",
	}
	if strings.Contains(fmt.Sprintf("%#v", dsModel), "ds-secret-key") {
		t.Fatalf("DeepSeekModel GoString leaked APIKey")
	}
	dsAgent, err := dshapp.NewAgent(dshapp.AgentConfig{
		Tools: []*dshapp.Tool{pingTool},
		Model: dsModel,
	})
	if err != nil {
		t.Fatalf("NewAgent(DeepSeekModel) failed: %v", err)
	}
	res, err := dsAgent.Run(ctx, "Say ping", who)
	if err != nil || res.Text != "pong: hi" || res.ModelCalls != 2 {
		t.Fatalf("DeepSeekModel agent failed: res=%+v err=%v", res, err)
	}

	// OpenAI-compatible mock server.
	var oaiTurn atomic.Int32
	oaiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			t.Errorf("unexpected OpenAI path: %s", r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer oai-secret-key" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if oaiTurn.Add(1) == 1 {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{{
					"message": map[string]any{
						"content": nil,
						"tool_calls": []map[string]any{{
							"id":   "call_oai_1",
							"type": "function",
							"function": map[string]any{
								"name":      "ping",
								"arguments": `{"msg":"hello"}`,
							},
						}},
					},
				}},
				"usage": map[string]any{"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{
				"message": map[string]any{"content": "openai pong: hello"},
			}},
			"usage": map[string]any{"prompt_tokens": 18, "completion_tokens": 7, "total_tokens": 25},
		})
	}))
	defer oaiSrv.Close()

	oaiModel := dshapp.OpenAIModel{
		BaseURL:       oaiSrv.URL + "/v1",
		APIKey:        "oai-secret-key",
		Name:          "gpt-4o-mini",
		ContextWindow: 65536,
		MaxTokens:     2048,
	}
	if strings.Contains(fmt.Sprintf("%#v", oaiModel), "oai-secret-key") {
		t.Fatalf("OpenAIModel GoString leaked APIKey")
	}
	oaiAgent, err := dshapp.NewAgent(dshapp.AgentConfig{
		Tools: []*dshapp.Tool{pingTool},
		Model: oaiModel,
	})
	if err != nil {
		t.Fatalf("NewAgent(OpenAIModel) failed: %v", err)
	}
	oaiRes, err := oaiAgent.Run(ctx, "Say hello", who)
	if err != nil || oaiRes.Text != "openai pong: hello" || oaiRes.Usage.TotalTokens != 40 {
		t.Fatalf("OpenAIModel agent failed: res=%+v err=%v", oaiRes, err)
	}

	// Enforce HTTPS + API key outside loopback.
	if _, err := dshapp.NewAgent(dshapp.AgentConfig{
		Model: dshapp.OpenAIModel{BaseURL: "http://api.example.com/v1", APIKey: "k", Name: "m"},
	}); !dshapp.HasErrorCode(err, dshapp.ErrInvalidInput) {
		t.Fatalf("expected INVALID_INPUT for non-loopback HTTP OpenAIModel, got %v", err)
	}
	if _, err := dshapp.NewAgent(dshapp.AgentConfig{
		Model: dshapp.OpenAIModel{BaseURL: "https://api.example.com/v1", Name: "m"},
	}); !dshapp.HasErrorCode(err, dshapp.ErrInvalidInput) {
		t.Fatalf("expected INVALID_INPUT for missing API key outside loopback, got %v", err)
	}
	if _, err := dshapp.NewAgent(dshapp.AgentConfig{
		Model: dshapp.DeepSeekModel{},
	}); !dshapp.HasErrorCode(err, dshapp.ErrNotConfigured) {
		t.Fatalf("expected NOT_CONFIGURED for DeepSeekModel without APIKey, got %v", err)
	}
}

func TestAgentConcurrentRuns(t *testing.T) {
	echoModel := dshapp.ScriptedModel(
		dshapp.ScriptFunc(func(_ context.Context, req dshapp.ModelRequest, _ int) (dshapp.ModelResponse, error) {
			return dshapp.ModelResponse{Text: "echo:" + req.Messages[0].Content}, nil
		}),
	)
	// Use a stateless custom Model for concurrent invocations.
	var stateless dshapp.Model = statelessModel{}
	_ = echoModel
	agent, err := dshapp.NewAgent(dshapp.AgentConfig{Model: stateless})
	if err != nil {
		t.Fatalf("NewAgent failed: %v", err)
	}

	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			msg := fmt.Sprintf("req-%d", i)
			res, err := agent.Run(context.Background(), msg, dshapp.Principal{Tenant: "t1", User: fmt.Sprintf("u%d", i)})
			if err != nil || res.Text != "ok:"+msg {
				t.Errorf("concurrent run %d failed: res=%+v err=%v", i, res, err)
			}
		}(i)
	}
	wg.Wait()
}

type statelessModel struct{}

func (statelessModel) Generate(_ context.Context, req dshapp.ModelRequest) (dshapp.ModelResponse, error) {
	return dshapp.ModelResponse{Text: "ok:" + req.Messages[0].Content}, nil
}
