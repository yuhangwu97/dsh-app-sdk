package dshapp_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	dshapp "github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

type stubKnowledge struct {
	fn func(ctx context.Context, query string, who dshapp.Principal, limit int) ([]dshapp.Passage, error)
}

func (s stubKnowledge) Search(ctx context.Context, query string, who dshapp.Principal, limit int) ([]dshapp.Passage, error) {
	return s.fn(ctx, query, who, limit)
}

func TestPassageMetadataAndUnifiedKnowledge(t *testing.T) {
	ctx := context.Background()
	who := dshapp.Principal{Tenant: "acme", User: "alice"}

	metaA := map[string]any{"page": 3, "productId": "rhd-pro", "verified": true}
	metaB := map[string]any{"page": 9, "productId": "rhd-lite", "score": 0.92}

	s1 := stubKnowledge{fn: func(context.Context, string, dshapp.Principal, int) ([]dshapp.Passage, error) {
		return []dshapp.Passage{
			{ID: "a1", Revision: "r1", Text: "first", Metadata: metaA},
			{ID: "federated:raw", Revision: "r1", Text: "shared", Metadata: map[string]any{"page": 1}},
			{ID: "b1", Revision: "r1", Text: "only-s1"},
		}, nil
	}}
	s2 := stubKnowledge{fn: func(context.Context, string, dshapp.Principal, int) ([]dshapp.Passage, error) {
		return []dshapp.Passage{
			{ID: "c1", Revision: "r1", Text: "third", Metadata: metaB},
			{ID: "doc2", Revision: "r2", Text: "from-named"},
		}, nil
	}}

	// Mixed unnamed + named sources reserve federated:: prefix for unnamed federated: IDs.
	uk, err := dshapp.NewUnifiedKnowledge(dshapp.UnifiedKnowledgeOptions{
		Tenant: "acme",
		Sources: []dshapp.KnowledgeMember{
			{Knowledge: s1},
			{Ref: "qdrant", Knowledge: s2},
		},
	})
	if err != nil {
		t.Fatalf("NewUnifiedKnowledge failed: %v", err)
	}
	hits, err := uk.Search(ctx, "query", who, 5)
	if err != nil {
		t.Fatalf("UnifiedKnowledge.Search failed: %v", err)
	}
	gotIDs := make([]string, len(hits))
	for i, h := range hits {
		gotIDs[i] = h.ID
	}
	wantIDs := []string{"a1", "federated:qdrant:c1", "federated::federated:raw", "federated:qdrant:doc2", "b1"}
	if !slices.Equal(gotIDs, wantIDs) {
		t.Fatalf("unexpected round-robin IDs: got=%v want=%v", gotIDs, wantIDs)
	}
	if !reflect.DeepEqual(hits[0].Metadata, metaA) || !reflect.DeepEqual(hits[1].Metadata, metaB) {
		t.Fatalf("metadata not preserved: %+v %+v", hits[0].Metadata, hits[1].Metadata)
	}
	// Mutating returned Metadata must not mutate source metadata.
	hits[0].Metadata["page"] = 999
	if metaA["page"] != 3 {
		t.Fatalf("source metadata mutated: %+v", metaA)
	}

	// RRF merge + deterministic tie-breaking.
	p := func(id string) dshapp.Passage { return dshapp.Passage{ID: id, Revision: "r1", Text: id} }
	rrfKB, err := dshapp.NewUnifiedKnowledge(dshapp.UnifiedKnowledgeOptions{
		Tenant: "acme",
		Merge:  "rrf",
		Sources: []dshapp.KnowledgeMember{
			{Knowledge: stubKnowledge{fn: func(context.Context, string, dshapp.Principal, int) ([]dshapp.Passage, error) {
				return []dshapp.Passage{p("a"), p("shared"), p("b")}, nil
			}}},
			{Knowledge: stubKnowledge{fn: func(context.Context, string, dshapp.Principal, int) ([]dshapp.Passage, error) {
				return []dshapp.Passage{p("c"), p("shared"), p("d")}, nil
			}}},
			{Knowledge: stubKnowledge{fn: func(context.Context, string, dshapp.Principal, int) ([]dshapp.Passage, error) {
				return []dshapp.Passage{p("e"), p("f"), p("shared")}, nil
			}}},
		},
	})
	if err != nil {
		t.Fatalf("NewUnifiedKnowledge(rrf) failed: %v", err)
	}
	rrfHits, err := rrfKB.Search(ctx, "q", who, 4)
	if err != nil {
		t.Fatalf("rrf Search failed: %v", err)
	}
	if len(rrfHits) != 4 || rrfHits[0].ID != "shared" || rrfHits[1].ID != "a" || rrfHits[2].ID != "c" || rrfHits[3].ID != "e" {
		t.Fatalf("unexpected RRF ranking: %+v", rrfHits)
	}

	// Fail-closed Rerank validation and bounding.
	rerankedKB, err := dshapp.NewUnifiedKnowledge(dshapp.UnifiedKnowledgeOptions{
		Tenant: "acme",
		Sources: []dshapp.KnowledgeMember{
			{Knowledge: stubKnowledge{fn: func(context.Context, string, dshapp.Principal, int) ([]dshapp.Passage, error) {
				return []dshapp.Passage{
					{ID: "1", Revision: "r1", Text: "one", Metadata: map[string]any{"page": 1}},
					{ID: "2", Revision: "r2", Text: "two", Metadata: map[string]any{"page": 2}},
					{ID: "3", Revision: "r3", Text: "three", Metadata: map[string]any{"page": 3}},
				}, nil
			}}},
		},
		Rerank: func(_ context.Context, _ string, passages []dshapp.Passage, _ dshapp.Principal) ([]dshapp.Passage, error) {
			passages[0].Text = "mutated-input"
			return []dshapp.Passage{passages[2], passages[1], {ID: "1", Revision: "r1", Text: "one"}}, nil
		},
	})
	if err != nil {
		t.Fatalf("NewUnifiedKnowledge(rerank) failed: %v", err)
	}
	rrOut, err := rerankedKB.Search(ctx, "q", who, 2)
	if err != nil {
		t.Fatalf("reranked Search failed: %v", err)
	}
	if len(rrOut) != 2 || rrOut[0].ID != "3" || rrOut[1].ID != "2" || rrOut[0].Metadata["page"] != 3 {
		t.Fatalf("unexpected reranked result: %+v", rrOut)
	}

	// Tampered/invented/duplicate passages from Rerank must fail closed with INVALID_OUTPUT.
	for _, badFn := range []func(context.Context, string, []dshapp.Passage, dshapp.Principal) ([]dshapp.Passage, error){
		func(context.Context, string, []dshapp.Passage, dshapp.Principal) ([]dshapp.Passage, error) {
			return []dshapp.Passage{{ID: "invented", Revision: "r1", Text: "one"}}, nil
		},
		func(_ context.Context, _ string, ps []dshapp.Passage, _ dshapp.Principal) ([]dshapp.Passage, error) {
			ps[0].Text = "tampered"
			return []dshapp.Passage{ps[0]}, nil
		},
		func(_ context.Context, _ string, ps []dshapp.Passage, _ dshapp.Principal) ([]dshapp.Passage, error) {
			return []dshapp.Passage{ps[0], ps[0]}, nil
		},
	} {
		badKB, _ := dshapp.NewUnifiedKnowledge(dshapp.UnifiedKnowledgeOptions{
			Tenant:  "acme",
			Sources: []dshapp.KnowledgeMember{{Knowledge: s1}},
			Rerank:  badFn,
		})
		if _, err := badKB.Search(ctx, "q", who, 2); !dshapp.HasErrorCode(err, dshapp.ErrInvalidOutput) {
			t.Fatalf("expected INVALID_OUTPUT from bad rerank, got %v", err)
		}
	}

	// Opt-in degrade tolerates transient errors, fails closed on DENIED / UNAUTHORIZED / ctx.Canceled / total failure.
	var degraded []dshapp.DegradedSource
	degradeKB, err := dshapp.NewUnifiedKnowledge(dshapp.UnifiedKnowledgeOptions{
		Tenant: "acme",
		Sources: []dshapp.KnowledgeMember{
			{Ref: "flaky", Knowledge: stubKnowledge{fn: func(context.Context, string, dshapp.Principal, int) ([]dshapp.Passage, error) {
				return nil, errors.New("postgres://secret:pass@db:5432")
			}}},
			{Ref: "healthy", Knowledge: stubKnowledge{fn: func(context.Context, string, dshapp.Principal, int) ([]dshapp.Passage, error) {
				return []dshapp.Passage{p("ok")}, nil
			}}},
		},
		OnSourceError: "degrade",
		OnDegraded:    func(d dshapp.DegradedSource) { degraded = append(degraded, d) },
	})
	if err != nil {
		t.Fatalf("NewUnifiedKnowledge(degrade) failed: %v", err)
	}
	degHits, err := degradeKB.Search(ctx, "q", who, 3)
	if err != nil || len(degHits) != 1 || degHits[0].ID != "federated:healthy:ok" {
		t.Fatalf("unexpected degrade hits=%+v err=%v", degHits, err)
	}
	if len(degraded) != 1 || degraded[0].Ref != "flaky" || degraded[0].Code != dshapp.ErrRuntimeFailed {
		t.Fatalf("unexpected degraded notification: %+v", degraded)
	}

	for _, code := range []string{dshapp.ErrDenied, dshapp.ErrUnauthorized, dshapp.ErrInvalidInput, dshapp.ErrInvalidOutput} {
		degraded = nil
		secKB, _ := dshapp.NewUnifiedKnowledge(dshapp.UnifiedKnowledgeOptions{
			Tenant: "acme",
			Sources: []dshapp.KnowledgeMember{
				{Ref: "blocked", Knowledge: stubKnowledge{fn: func(context.Context, string, dshapp.Principal, int) ([]dshapp.Passage, error) {
					return nil, dshapp.NewAppError(code)
				}}},
				{Ref: "healthy", Knowledge: stubKnowledge{fn: func(context.Context, string, dshapp.Principal, int) ([]dshapp.Passage, error) {
					return []dshapp.Passage{p("ok")}, nil
				}}},
			},
			OnSourceError: "degrade",
			OnDegraded:    func(d dshapp.DegradedSource) { degraded = append(degraded, d) },
		})
		if _, err := secKB.Search(ctx, "q", who, 3); !dshapp.HasErrorCode(err, code) || len(degraded) != 0 {
			t.Fatalf("expected fail-closed %s with 0 degraded events, got err=%v degraded=%+v", code, err, degraded)
		}
	}

	// Caller cancellation fails closed even in degrade mode.
	cancelCtx, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := degradeKB.Search(cancelCtx, "q", who, 3); !dshapp.HasErrorCode(err, dshapp.ErrAborted) {
		t.Fatalf("expected ABORTED on canceled ctx, got %v", err)
	}

	// Total source failure fails closed.
	allFailKB, _ := dshapp.NewUnifiedKnowledge(dshapp.UnifiedKnowledgeOptions{
		Tenant: "acme",
		Sources: []dshapp.KnowledgeMember{
			{Ref: "f1", Knowledge: stubKnowledge{fn: func(context.Context, string, dshapp.Principal, int) ([]dshapp.Passage, error) {
				return nil, dshapp.NewAppError("TIMEOUT")
			}}},
			{Ref: "f2", Knowledge: stubKnowledge{fn: func(context.Context, string, dshapp.Principal, int) ([]dshapp.Passage, error) {
				return nil, dshapp.NewAppError(dshapp.ErrModelUnavailable)
			}}},
		},
		OnSourceError: "degrade",
	})
	if _, err := allFailKB.Search(ctx, "q", who, 3); !dshapp.HasErrorCode(err, "TIMEOUT") {
		t.Fatalf("expected TIMEOUT on total failure, got %v", err)
	}
}

func TestScopedKnowledgeAdapter(t *testing.T) {
	ctx := context.Background()
	alice := dshapp.Principal{Tenant: "acme", User: "alice"}
	bob := dshapp.Principal{Tenant: "acme", User: "bob"}
	otherTenant := dshapp.Principal{Tenant: "beta", User: "alice"}

	var searchCalls atomic.Int32
	scoped, err := dshapp.NewScopedKnowledge(dshapp.ScopedKnowledgeConfig{
		Tenant:    "acme",
		ProductID: "prod-1",
		Scope:     "qdrant:manuals",
		Authorize: func(_ context.Context, who dshapp.Principal) (bool, error) {
			return who.User == "alice", nil
		},
		SearchFn: func(_ context.Context, query string, who dshapp.Principal, limit int) ([]dshapp.Passage, error) {
			searchCalls.Add(1)
			if query == "bad-passage" {
				return []dshapp.Passage{{ID: "", Text: "missing id"}}, nil
			}
			if query == "cross-product" {
				return []dshapp.Passage{{ID: "x", Revision: "r1", Text: "leak", Metadata: map[string]any{"productId": "prod-2"}}}, nil
			}
			return []dshapp.Passage{
				{ID: "p1", Revision: "r1", Text: "manual 1", Metadata: map[string]any{"productId": "prod-1", "page": 1}},
				{ID: "p2", Revision: "r1", Text: "manual 2", Metadata: map[string]any{"productId": "prod-1", "page": 2}},
				{ID: "p3", Revision: "r1", Text: "manual 3", Metadata: map[string]any{"productId": "prod-1", "page": 3}},
			}, nil
		},
	})
	if err != nil {
		t.Fatalf("NewScopedKnowledge failed: %v", err)
	}

	// Verify BindingID and RevalidateHistory stamping, including through UnifiedKnowledge.
	hk, ok := scoped.(dshapp.HistoryRevalidatingKnowledge)
	if !ok || !hk.RevalidateHistory() || len(hk.BindingID()) != 64 {
		t.Fatalf("expected HistoryRevalidatingKnowledge with sha256 BindingID, got ok=%v hk=%+v", ok, hk)
	}
	fed, err := dshapp.NewUnifiedKnowledge(dshapp.UnifiedKnowledgeOptions{
		Tenant:  "acme",
		Sources: []dshapp.KnowledgeMember{{Ref: "qdrant", Knowledge: scoped}},
	})
	if err != nil || !fed.RevalidateHistory() || len(fed.BindingID()) != 64 {
		t.Fatalf("expected federated RevalidateHistory+BindingID, got fed=%+v err=%v", fed, err)
	}

	// Tenant mismatch and unauthorized user fail BEFORE SearchFn is called.
	if _, err := scoped.Search(ctx, "setup", otherTenant, 2); !dshapp.HasErrorCode(err, dshapp.ErrDenied) {
		t.Fatalf("expected DENIED for other tenant, got %v", err)
	}
	if _, err := scoped.Search(ctx, "setup", bob, 2); !dshapp.HasErrorCode(err, dshapp.ErrDenied) {
		t.Fatalf("expected DENIED for unauthorized bob, got %v", err)
	}
	if searchCalls.Load() != 0 {
		t.Fatalf("SearchFn must not run when Authorize/tenant fails, calls=%d", searchCalls.Load())
	}

	// Authorized search bounds output to limit and preserves cloned metadata.
	hits, err := scoped.Search(ctx, "setup", alice, 2)
	if err != nil || len(hits) != 2 || hits[0].Metadata["page"] != 1 {
		t.Fatalf("unexpected scoped search hits=%+v err=%v", hits, err)
	}

	// Invalid passage and cross-product metadata mismatch fail closed.
	if _, err := scoped.Search(ctx, "bad-passage", alice, 2); !dshapp.HasErrorCode(err, dshapp.ErrInvalidOutput) {
		t.Fatalf("expected INVALID_OUTPUT for empty ID, got %v", err)
	}
	if _, err := scoped.Search(ctx, "cross-product", alice, 2); !dshapp.HasErrorCode(err, dshapp.ErrInvalidOutput) {
		t.Fatalf("expected INVALID_OUTPUT for cross-product metadata, got %v", err)
	}
}

func TestInMemoryMCPServerJSONRPCAndAgentBridge(t *testing.T) {
	ctx := context.Background()
	alice := dshapp.Principal{Tenant: "acme", User: "alice"}
	reviewer := dshapp.Principal{Tenant: "acme", User: "reviewer"}

	srv, err := dshapp.NewInMemoryMCPServer(dshapp.InMemoryMCPServerOptions{
		Name:           "rhd-mcp",
		Version:        "2.0.0",
		MaxCalls:       2,
		MaxOutputBytes: 128,
		CallTimeout:    60 * time.Millisecond,
		Tools: []dshapp.MCPToolDef{
			{
				Name:        "echo_ticket",
				Description: "Echoes a support ticket",
				ReadOnly:    true,
				Parameters: map[string]any{
					"type":                 "object",
					"properties":           map[string]any{"id": map[string]any{"type": "string"}, "pad": map[string]any{"type": "integer"}},
					"required":             []string{"id"},
					"additionalProperties": false,
				},
				Authorize: func(_ context.Context, p dshapp.Principal, _ map[string]any) (bool, error) {
					return p.User == "alice", nil
				},
				Execute: func(_ context.Context, _ dshapp.ToolContext, args map[string]any) (any, error) {
					if pad, ok := args["pad"].(int64); ok && pad > 0 {
						return map[string]any{"blob": strings.Repeat("x", int(pad))}, nil
					}
					return map[string]any{"ticket": args["id"], "status": "open"}, nil
				},
			},
			{
				Name:        "slow_tool",
				Description: "Sleeps past timeout",
				ReadOnly:    true,
				Authorize:   func(context.Context, dshapp.Principal, map[string]any) (bool, error) { return true, nil },
				Execute: func(context.Context, dshapp.ToolContext, map[string]any) (any, error) {
					time.Sleep(250 * time.Millisecond)
					return map[string]any{"ok": true}, nil
				},
			},
			{
				Name:        "close_ticket",
				Description: "Closes a ticket with HITL approval",
				Write:       true,
				Parameters: map[string]any{
					"type":                 "object",
					"properties":           map[string]any{"id": map[string]any{"type": "string"}},
					"required":             []string{"id"},
					"additionalProperties": false,
				},
				Approval: &dshapp.ToolApproval{
					Write: true,
					Reviewer: func(_ context.Context, rev, owner dshapp.Principal, _ map[string]any) (bool, error) {
						return rev.User == "reviewer" && rev.User != owner.User, nil
					},
				},
				Authorize: func(context.Context, dshapp.Principal, map[string]any) (bool, error) { return true, nil },
				Execute: func(_ context.Context, _ dshapp.ToolContext, args map[string]any) (any, error) {
					return map[string]any{"closed": args["id"]}, nil
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("NewInMemoryMCPServer failed: %v", err)
	}

	// 1. Per-request call cap enforcement via WithMCPRequestState.
	reqCtx := dshapp.WithMCPRequestState(ctx)
	for i := 0; i < 2; i++ {
		if _, err := srv.CallTool(reqCtx, alice, "echo_ticket", map[string]any{"id": "T-1"}); err != nil {
			t.Fatalf("CallTool #%d failed: %v", i+1, err)
		}
	}
	if _, err := srv.CallTool(reqCtx, alice, "echo_ticket", map[string]any{"id": "T-1"}); !dshapp.HasErrorCode(err, dshapp.ErrToolFailed) {
		t.Fatalf("expected TOOL_FAILED on MaxCalls exceeded, got %v", err)
	}

	// 2. Output byte cap enforcement.
	if _, err := srv.CallTool(ctx, alice, "echo_ticket", map[string]any{"id": "T-1", "pad": 200}); !dshapp.HasErrorCode(err, dshapp.ErrInvalidOutput) {
		t.Fatalf("expected INVALID_OUTPUT on output byte cap, got %v", err)
	}

	// 3. Per-call timeout enforcement (even when Execute ignores ctx).
	if _, err := srv.CallTool(ctx, alice, "slow_tool", nil); !dshapp.HasErrorCode(err, dshapp.ErrToolFailed) {
		t.Fatalf("expected TOOL_FAILED on call timeout, got %v", err)
	}

	// 4. JSON-RPC handler over HTTP (/api/mcp).
	httpSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		out, err := srv.HandleJSONRPC(r.Context(), alice, body)
		if err != nil {
			http.Error(w, "err", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(out)
	}))
	defer httpSrv.Close()

	rpcCall := func(payload string) map[string]any {
		resp, err := http.Post(httpSrv.URL+"/api/mcp", "application/json", bytes.NewBufferString(payload))
		if err != nil {
			t.Fatalf("POST /api/mcp failed: %v", err)
		}
		defer resp.Body.Close()
		var decoded map[string]any
		if err := json.NewDecoder(resp.Body).Decode(&decoded); err != nil {
			t.Fatalf("decode JSON-RPC response failed: %v", err)
		}
		return decoded
	}

	initRes := rpcCall(`{"jsonrpc":"2.0","id":1,"method":"initialize"}`)
	if initRes["result"].(map[string]any)["serverInfo"].(map[string]any)["name"] != "rhd-mcp" {
		t.Fatalf("unexpected initialize result: %+v", initRes)
	}
	pingRes := rpcCall(`{"jsonrpc":"2.0","id":2,"method":"ping"}`)
	if pingRes["error"] != nil {
		t.Fatalf("ping failed: %+v", pingRes)
	}
	listRes := rpcCall(`{"jsonrpc":"2.0","id":3,"method":"tools/list"}`)
	toolsList := listRes["result"].(map[string]any)["tools"].([]any)
	if len(toolsList) != 3 {
		t.Fatalf("expected 3 tools from tools/list, got %d", len(toolsList))
	}
	callRes := rpcCall(`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"echo_ticket","arguments":{"id":"T-42"}}}`)
	sc := callRes["result"].(map[string]any)["structuredContent"].(map[string]any)
	if sc["ticket"] != "T-42" {
		t.Fatalf("unexpected tools/call result: %+v", callRes)
	}

	// 5. MCPServerToTools inside NewAgent preserves Write/Approval guardrails + Middleware.
	tools, err := dshapp.MCPServerToTools(srv)
	if err != nil {
		t.Fatalf("MCPServerToTools failed: %v", err)
	}
	var wrappedCount atomic.Int32
	mw := dshapp.AgentMiddleware{
		WrapToolCall: func(c context.Context, info dshapp.ToolCallInfo, next dshapp.ToolCallFunc) (any, error) {
			wrappedCount.Add(1)
			return next(c, info)
		},
	}
	store := dshapp.NewMemoryCheckpointStore("acme")
	model := dshapp.ScriptedModel(
		dshapp.ScriptToolCall("echo_ticket", map[string]any{"id": "T-9"}),
		dshapp.ScriptToolCall("close_ticket", map[string]any{"id": "T-9"}),
		dshapp.ScriptText("Ticket T-9 closed."),
	)
	agent, err := dshapp.NewAgent(dshapp.AgentConfig{
		Tools:         tools,
		Model:         model,
		ApprovalStore: store,
		Middlewares:   []dshapp.AgentMiddleware{mw},
	})
	if err != nil {
		t.Fatalf("NewAgent with MCP tools failed: %v", err)
	}

	paused, err := agent.Run(ctx, "close ticket T-9", alice)
	if err != nil || paused.Status != "pending_approval" || paused.PendingApproval.ToolName != "close_ticket" {
		t.Fatalf("expected pending_approval for write MCP tool, got res=%+v err=%v", paused, err)
	}
	resumed, err := agent.ResumeApproval(ctx, reviewer, paused.RunID, dshapp.ApprovalDecision{Action: "approve"})
	if err != nil || resumed.Status != "completed" || resumed.Text != "Ticket T-9 closed." {
		t.Fatalf("expected completed after approval, got res=%+v err=%v", resumed, err)
	}
	if wrappedCount.Load() != 2 {
		t.Fatalf("expected AgentMiddleware WrapToolCall to run twice, got %d", wrappedCount.Load())
	}

	// Unguarded write MCP tool must be rejected by ValidateWriteTools in NewAgent.
	unguardedSrv, err := dshapp.NewInMemoryMCPServer(dshapp.InMemoryMCPServerOptions{
		Tools: []dshapp.MCPToolDef{{
			Name:        "bad_write",
			Description: "Unguarded write",
			Write:       true,
			Authorize:   func(context.Context, dshapp.Principal, map[string]any) (bool, error) { return true, nil },
			Execute:     func(context.Context, dshapp.ToolContext, map[string]any) (any, error) { return "ok", nil },
		}},
	})
	if err != nil {
		t.Fatalf("NewInMemoryMCPServer(unguarded) failed: %v", err)
	}
	unguardedTools, _ := dshapp.MCPServerToTools(unguardedSrv)
	if _, err := dshapp.NewAgent(dshapp.AgentConfig{Tools: unguardedTools, Model: dshapp.ScriptedModel(dshapp.ScriptText("hi"))}); !dshapp.HasErrorCode(err, dshapp.ErrInvalidInput) {
		t.Fatalf("expected INVALID_INPUT for unguarded write MCP tool, got %v", err)
	}
}

func TestFieldMaskingAndPolicyFingerprint(t *testing.T) {
	ctx := context.Background()
	who := dshapp.Principal{Tenant: "acme", User: "alice"}

	policy, err := dshapp.NewFieldMaskingPolicy(
		dshapp.FieldMaskRule{Field: "ssn", Action: dshapp.MaskRedact},
		dshapp.FieldMaskRule{Field: "phone", Action: dshapp.MaskKeepTail, KeepTail: 4},
		dshapp.FieldMaskRule{Field: "email", Action: dshapp.MaskHash},
		dshapp.FieldMaskRule{Field: "customer.secretToken", Action: dshapp.MaskDrop},
	)
	if err != nil {
		t.Fatalf("NewFieldMaskingPolicy failed: %v", err)
	}

	input := map[string]any{
		"name": "Alice",
		"ssn":  "123-45-6789",
		"customer": map[string]any{
			"phone":       "4155551234",
			"email":       "alice@example.com",
			"secretToken": "tok_live_999",
		},
		"contacts": []any{
			map[string]any{"phone": "9998887777", "note": "primary"},
		},
	}

	masked := policy.MaskMap(input)
	if masked["ssn"] != "[REDACTED]" {
		t.Fatalf("expected MaskRedact on ssn, got %v", masked["ssn"])
	}
	cust := masked["customer"].(map[string]any)
	if cust["phone"] != "******1234" {
		t.Fatalf("expected MaskKeepTail on phone, got %v", cust["phone"])
	}
	sum := sha256.Sum256([]byte("alice@example.com"))
	wantHash := "sha256:" + hex.EncodeToString(sum[:])
	if cust["email"] != wantHash {
		t.Fatalf("expected MaskHash=%s, got %v", wantHash, cust["email"])
	}
	if _, exists := cust["secretToken"]; exists {
		t.Fatalf("expected MaskDrop to remove customer.secretToken")
	}
	contacts := masked["contacts"].([]any)
	if contacts[0].(map[string]any)["phone"] != "******7777" {
		t.Fatalf("expected recursive slice masking, got %+v", contacts)
	}
	// Input map and nested maps/slices must remain unmutated.
	if input["ssn"] != "123-45-6789" || input["customer"].(map[string]any)["secretToken"] != "tok_live_999" {
		t.Fatalf("input map mutated: %+v", input)
	}

	// Integration with NewFieldMaskingMiddleware inside NewAgent: LLM sees masked JSON only.
	lookupTool, err := dshapp.NewTool(dshapp.ToolSpec{
		Name:        "lookup_user",
		Description: "Looks up user profile",
		Authorize:   func(context.Context, dshapp.Principal, map[string]any) (bool, error) { return true, nil },
		Execute: func(context.Context, dshapp.ToolContext, map[string]any) (any, error) {
			return map[string]any{
				"name":  "Alice",
				"ssn":   "123-45-6789",
				"phone": "4155551234",
				"customer": map[string]any{
					"secretToken": "tok_live_999",
				},
			}, nil
		},
	})
	if err != nil {
		t.Fatalf("NewTool failed: %v", err)
	}

	model := dshapp.ScriptedModel(
		dshapp.ScriptToolCall("lookup_user", map[string]any{}),
		dshapp.ScriptFunc(func(_ context.Context, req dshapp.ModelRequest, _ int) (dshapp.ModelResponse, error) {
			last := req.Messages[len(req.Messages)-1]
			if last.Role != "tool" || strings.Contains(last.Content, "123-45-6789") || strings.Contains(last.Content, "tok_live_999") {
				return dshapp.ModelResponse{}, dshapp.NewAppError(dshapp.ErrInvalidOutput, "unmasked PII reached model")
			}
			if !strings.Contains(last.Content, "[REDACTED]") || !strings.Contains(last.Content, "******1234") {
				return dshapp.ModelResponse{}, dshapp.NewAppError(dshapp.ErrInvalidOutput, "missing masked values")
			}
			return dshapp.ModelResponse{Text: "Profile verified."}, nil
		}),
	)

	agent, err := dshapp.NewAgent(dshapp.AgentConfig{
		Tools: []*dshapp.Tool{lookupTool},
		Model: model,
		Middlewares: []dshapp.AgentMiddleware{
			dshapp.NewFieldMaskingMiddleware(func(_ context.Context, _ dshapp.Principal, toolName string) (*dshapp.FieldMaskingPolicy, error) {
				if toolName == "lookup_user" {
					return policy, nil
				}
				return nil, nil
			}),
		},
	})
	if err != nil {
		t.Fatalf("NewAgent(masking) failed: %v", err)
	}
	res, err := agent.Run(ctx, "check alice", who)
	if err != nil || res.Text != "Profile verified." {
		t.Fatalf("Agent.Run with masking failed: res=%+v err=%v", res, err)
	}

	// PolicyFingerprint determinism & VerifyPolicyFingerprint.
	fp1 := dshapp.PolicyFingerprint("tenant-a", map[string]any{"b": 2, "a": 1}, []string{"r1", "r2"})
	fp2 := dshapp.PolicyFingerprint("tenant-a", map[string]any{"a": 1, "b": 2}, []string{"r1", "r2"})
	fp3 := dshapp.PolicyFingerprint("tenant-a", map[string]any{"a": 1, "b": 3}, []string{"r1", "r2"})
	if len(fp1) != 64 || fp1 != fp2 || fp1 == fp3 {
		t.Fatalf("unexpected fingerprint behavior: fp1=%s fp2=%s fp3=%s", fp1, fp2, fp3)
	}
	if err := dshapp.VerifyPolicyFingerprint(fp1, fp2); err != nil {
		t.Fatalf("expected matching fingerprint to verify, got %v", err)
	}
	if err := dshapp.VerifyPolicyFingerprint(fp1, fp3); !dshapp.HasErrorCode(err, dshapp.ErrDenied) {
		t.Fatalf("expected DENIED on fingerprint mismatch, got %v", err)
	}
	if err := dshapp.VerifyPolicyFingerprint("", fp1); !dshapp.HasErrorCode(err, dshapp.ErrDenied) {
		t.Fatalf("expected DENIED on empty expected fingerprint, got %v", err)
	}
}
