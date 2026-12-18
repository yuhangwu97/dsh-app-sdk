package dshapp_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	dshapp "github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

func TestDSHBridgeInvokeAndModelProxy(t *testing.T) {
	ctx := context.Background()
	who := dshapp.Principal{Tenant: "acme", User: "alice"}

	var realKeySeen atomic.Bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-api-key") == "real-upstream-deepseek-key" {
			realKeySeen.Store(true)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":      "msg_up",
			"type":    "message",
			"role":    "assistant",
			"content": []map[string]any{{"type": "text", "text": "from-upstream"}},
		})
	}))
	defer upstream.Close()

	orderTool, err := dshapp.NewTool(dshapp.ToolSpec{
		Name:        "lookup_order",
		Description: "Looks up an order",
		Parameters: map[string]any{
			"type":       "object",
			"properties": map[string]any{"orderId": map[string]any{"type": "string"}},
			"required":   []string{"orderId"},
		},
		Authorize: func(_ context.Context, p dshapp.Principal, args map[string]any) (bool, error) {
			return p.Tenant == "acme" && args["orderId"] == "A41", nil
		},
		Execute: func(_ context.Context, tc dshapp.ToolContext, args map[string]any) (any, error) {
			return map[string]any{"orderId": args["orderId"], "user": tc.Principal.User, "daysLeft": 9}, nil
		},
	})
	if err != nil {
		t.Fatalf("NewTool failed: %v", err)
	}

	res, err := dshapp.RunWithDSHBridge(ctx, dshapp.DSHBridgeRunConfig{
		DSHBridgeConfig: dshapp.DSHBridgeConfig{
			Tools:         []*dshapp.Tool{orderTool},
			RequiredTools: []string{"lookup_order"},
			Model: dshapp.DeepSeekModel{
				APIKey:  "real-upstream-deepseek-key",
				Name:    "deepseek-v4-flash",
				BaseURL: upstream.URL + "/anthropic",
			},
			MaxModelCalls: 3,
		},
		Runner: func(ctx context.Context, bridge *dshapp.DSHBridge) (string, error) {
			// Verify real API key is NEVER exposed in child env.
			for _, kv := range bridge.Env() {
				if strings.Contains(kv, "real-upstream-deepseek-key") {
					t.Errorf("real API key leaked into bridge env: %s", kv)
				}
			}

			// 1) Wrong bearer token rejected with 403.
			badReq, _ := http.NewRequestWithContext(ctx, http.MethodPost, bridge.URL()+"/invoke", strings.NewReader(`{"name":"lookup_order","args":{"orderId":"A41"}}`))
			badReq.Header.Set("Authorization", "Bearer wrong-token")
			badRes, err := http.DefaultClient.Do(badReq)
			if err != nil {
				return "", err
			}
			badRes.Body.Close()
			if badRes.StatusCode != http.StatusForbidden {
				t.Errorf("expected 403 on wrong invoke token, got %d", badRes.StatusCode)
			}

			// 2) Valid /invoke dispatches straight into Go in-process Tool.Invoke.
			invReq, _ := http.NewRequestWithContext(ctx, http.MethodPost, bridge.URL()+"/invoke", strings.NewReader(`{"name":"lookup_order","args":{"orderId":"A41"}}`))
			invReq.Header.Set("Authorization", "Bearer "+bridge.ToolToken())
			invReq.Header.Set("Content-Type", "application/json")
			invRes, err := http.DefaultClient.Do(invReq)
			if err != nil {
				return "", err
			}
			invBody, _ := io.ReadAll(invRes.Body)
			invRes.Body.Close()
			if invRes.StatusCode != http.StatusOK || !strings.Contains(string(invBody), `"daysLeft":9`) {
				t.Errorf("unexpected /invoke response: status=%d body=%s", invRes.StatusCode, string(invBody))
			}

			// 3) Model proxy accepts ephemeral model token and injects real key inside Go.
			mPayload := `{"model":"deepseek-v4-flash","messages":[{"role":"user","content":"hi"}],"tools":[{"name":"lookup_order"}]}`
			mReq, _ := http.NewRequestWithContext(ctx, http.MethodPost, bridge.URL()+"/v1/messages", strings.NewReader(mPayload))
			mReq.Header.Set("x-api-key", bridge.ModelToken())
			mReq.Header.Set("Content-Type", "application/json")
			mRes, err := http.DefaultClient.Do(mReq)
			if err != nil {
				return "", err
			}
			mBody, _ := io.ReadAll(mRes.Body)
			mRes.Body.Close()
			if mRes.StatusCode != http.StatusOK || !strings.Contains(string(mBody), "from-upstream") {
				t.Errorf("unexpected model proxy response: status=%d body=%s", mRes.StatusCode, string(mBody))
			}
			return "bridged-answer", nil
		},
	}, who)
	if err != nil {
		t.Fatalf("RunWithDSHBridge failed: %v", err)
	}
	if !realKeySeen.Load() {
		t.Fatalf("expected upstream to receive real API key injected by Go host")
	}
	if res.Text != "bridged-answer" || res.ModelCalls != 1 || len(res.Receipts) != 1 || res.Receipts[0] != "lookup_order" {
		t.Fatalf("unexpected bridge result: %+v", res)
	}
}

func TestDSHBridgeRejectsUnexpectedToolAndSubprocessExecution(t *testing.T) {
	ctx := context.Background()
	who := dshapp.Principal{Tenant: "acme", User: "bob"}

	tool, _ := dshapp.NewTool(dshapp.ToolSpec{
		Name:        "safe_tool",
		Description: "Safe tool",
		Authorize:   func(context.Context, dshapp.Principal, map[string]any) (bool, error) { return true, nil },
		Execute: func(context.Context, dshapp.ToolContext, map[string]any) (any, error) {
			return map[string]any{"ok": true}, nil
		},
	})

	// Unexpected tool in model payload triggers UNEXPECTED_TOOL failure.
	_, err := dshapp.RunWithDSHBridge(ctx, dshapp.DSHBridgeRunConfig{
		DSHBridgeConfig: dshapp.DSHBridgeConfig{
			Tools: []*dshapp.Tool{tool},
			Model: dshapp.ScriptedModel(dshapp.ScriptText("hello")),
		},
		Runner: func(ctx context.Context, bridge *dshapp.DSHBridge) (string, error) {
			req, _ := http.NewRequestWithContext(ctx, http.MethodPost, bridge.URL()+"/v1/messages",
				strings.NewReader(`{"model":"deepseek-v4-flash","messages":[{"role":"user","content":"hi"}],"tools":[{"name":"bash"}]}`))
			req.Header.Set("x-api-key", bridge.ModelToken())
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				return "", err
			}
			res.Body.Close()
			return "ignored", nil
		},
	}, who)
	if !dshapp.HasErrorCode(err, dshapp.ErrUnexpectedTool) {
		t.Fatalf("expected UNEXPECTED_TOOL, got %v", err)
	}

	// Real OS subprocess exercising the loopback bridge (re-invoking this test binary).
	res, err := dshapp.RunWithDSHBridge(ctx, dshapp.DSHBridgeRunConfig{
		DSHBridgeConfig: dshapp.DSHBridgeConfig{
			Tools:         []*dshapp.Tool{tool},
			RequiredTools: []string{"safe_tool"},
			Model:         dshapp.ScriptedModel(dshapp.ScriptText("sse-ok")),
		},
		Command: []string{os.Args[0], "-test.run=^TestDSHBridgeSubprocessHelper$"},
		Env:     []string{"DSH_BRIDGE_HELPER=1"},
	}, who)
	if err != nil {
		t.Fatalf("real subprocess bridge failed: %v", err)
	}
	if res.ModelCalls != 1 || len(res.Receipts) != 1 || res.Receipts[0] != "safe_tool" || !strings.Contains(res.Text, "SUBPROCESS_OK") {
		t.Fatalf("unexpected subprocess bridge result: %+v", res)
	}

	// OpenAI-compatible proxy injects real Bearer API key inside Go host.
	var oaiKeySeen atomic.Bool
	oaiUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "Bearer real-oai-key" {
			oaiKeySeen.Store(true)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{"message": map[string]any{"role": "assistant", "content": "oai-proxied"}}},
		})
	}))
	defer oaiUpstream.Close()

	oaiRes, err := dshapp.RunWithDSHBridge(ctx, dshapp.DSHBridgeRunConfig{
		DSHBridgeConfig: dshapp.DSHBridgeConfig{
			Tools: []*dshapp.Tool{tool},
			Model: dshapp.OpenAIModel{
				BaseURL: oaiUpstream.URL + "/v1",
				APIKey:  "real-oai-key",
				Name:    "gpt-4o-mini",
			},
		},
		Runner: func(ctx context.Context, bridge *dshapp.DSHBridge) (string, error) {
			req, _ := http.NewRequestWithContext(ctx, http.MethodPost, bridge.URL()+"/v1/chat/completions",
				strings.NewReader(`{"model":"gpt-4o-mini","messages":[{"role":"user","content":"hi"}],"tools":[{"type":"function","function":{"name":"safe_tool"}}]}`))
			req.Header.Set("Authorization", "Bearer "+bridge.ModelToken())
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				return "", err
			}
			body, _ := io.ReadAll(res.Body)
			res.Body.Close()
			if res.StatusCode != http.StatusOK || !strings.Contains(string(body), "oai-proxied") {
				t.Errorf("unexpected OpenAI proxy response: status=%d body=%s", res.StatusCode, string(body))
			}
			return "oai-ok", nil
		},
	}, who)
	if err != nil || !oaiKeySeen.Load() || oaiRes.Text != "oai-ok" {
		t.Fatalf("OpenAI bridge proxy failed: seen=%v res=%+v err=%v", oaiKeySeen.Load(), oaiRes, err)
	}
}

func TestDSHBridgeSubprocessHelper(t *testing.T) {
	if os.Getenv("DSH_BRIDGE_HELPER") != "1" {
		return
	}
	bridgeURL := os.Getenv("APP_BRIDGE")
	toolToken := os.Getenv("APP_TOKEN")
	modelToken := os.Getenv("DEEPSEEK_API_KEY")

	// Invoke host tool over loopback bridge.
	req, _ := http.NewRequest(http.MethodPost, bridgeURL+"/invoke", bytes.NewBufferString(`{"name":"safe_tool","args":{}}`))
	req.Header.Set("Authorization", "Bearer "+toolToken)
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil || res.StatusCode != http.StatusOK {
		os.Exit(2)
	}
	res.Body.Close()

	// Call SSE model proxy over loopback bridge.
	mReq, _ := http.NewRequest(http.MethodPost, bridgeURL+"/v1/messages", bytes.NewBufferString(`{"model":"deepseek-v4-flash","stream":true,"messages":[{"role":"user","content":"ping"}],"tools":[{"name":"safe_tool"}]}`))
	mReq.Header.Set("x-api-key", modelToken)
	mReq.Header.Set("Accept", "text/event-stream")
	mRes, err := http.DefaultClient.Do(mReq)
	if err != nil || mRes.StatusCode != http.StatusOK {
		os.Exit(3)
	}
	body, _ := io.ReadAll(mRes.Body)
	mRes.Body.Close()
	if !strings.Contains(string(body), "sse-ok") {
		os.Exit(4)
	}
	_, _ = os.Stdout.WriteString("SUBPROCESS_OK\n")
}
