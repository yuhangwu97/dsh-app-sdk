package dshapp

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
)

func probeServer(t *testing.T, path string, status int, body string) *Client {
	t.Helper()
	return newClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != path || r.Header.Get("Authorization") != "" {
			t.Errorf("unexpected probe request %s %s", r.Method, r.URL.Path)
		}
		w.Header().Set("X-Request-Id", "probe-1")
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(status)
		io.WriteString(w, body)
	})
}

func TestHealthzAndReadyz(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name, path, body string
		status           int
		code             string
		call             func(*Client) error
	}{
		{"healthz ok", "/healthz", `{"status":"ok"}`, 200, "", func(c *Client) error { return c.Healthz(ctx) }},
		{"readyz ok", "/readyz", `{"status":"ready"}`, 200, "", func(c *Client) error { return c.Readyz(ctx) }},
		{"healthz down", "/healthz", `{"status":"unhealthy"}`, 503, "UNHEALTHY", func(c *Client) error { return c.Healthz(ctx) }},
		{"readyz down", "/readyz", `{"status":"not_ready"}`, 503, "NOT_READY", func(c *Client) error { return c.Readyz(ctx) }},
		{"disabled", "/healthz", `{"error":{"code":"NOT_FOUND"}}`, 404, "NOT_FOUND", func(c *Client) error { return c.Healthz(ctx) }},
		{"wrong body", "/readyz", `{"status":"ok"}`, 200, "INVALID_RESPONSE", func(c *Client) error { return c.Readyz(ctx) }},
		{"leaky 503", "/healthz", `{"detail":"private"}`, 503, "INVALID_RESPONSE", func(c *Client) error { return c.Healthz(ctx) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := probeServer(t, tc.path, tc.status, tc.body)
			err := tc.call(client)
			if tc.code == "" {
				if err != nil {
					t.Fatalf("expected ok, got %v", err)
				}
			} else {
				checkError(t, err, tc.status, tc.code)
				if api, _ := err.(*APIError); api.RequestID != "probe-1" {
					t.Fatalf("missing request id on error: %q", api.RequestID)
				}
			}
			if client.LastRequestID() != "probe-1" {
				t.Fatalf("LastRequestID = %q", client.LastRequestID())
			}
		})
	}
	client := probeServer(t, "/healthz", 200, `{"status":"ok"}`)
	if err := client.Healthz(nil); err == nil { //nolint:staticcheck
		t.Fatal("accepted nil context")
	}
}

func TestMetrics(t *testing.T) {
	const secret = "metrics_secret_token_ABC123"
	const exposition = "# TYPE test_counter counter\ntest_counter 1\n"
	client := newClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/metrics" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		switch auth := r.Header.Get("Authorization"); {
		case auth == "":
			w.Header().Set("WWW-Authenticate", "Bearer")
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(401)
			io.WriteString(w, `{"error":{"code":"UNAUTHORIZED"}}`)
		case auth != "Bearer "+secret:
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(403)
			io.WriteString(w, `{"error":{"code":"DENIED"}}`)
		default:
			w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
			io.WriteString(w, exposition)
		}
	})
	ctx := context.Background()
	text, err := client.Metrics(ctx, secret)
	if err != nil || text != exposition {
		t.Fatalf("bad metrics %q, %v", text, err)
	}
	_, err = client.Metrics(ctx, "")
	checkError(t, err, 401, "UNAUTHORIZED")
	_, err = client.Metrics(ctx, "metrics_secret_token_ABC124")
	checkError(t, err, 403, "DENIED")
	_, err = client.Metrics(ctx, "bad token\r\nX-Injected: private")
	checkError(t, err, 0, "INVALID_INPUT")
	if strings.Contains(err.Error(), secret) {
		t.Fatal("error disclosed token")
	}

	open := newClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			t.Error("sent credentials to open metrics")
		}
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		io.WriteString(w, exposition)
	})
	if text, err = open.Metrics(ctx, ""); err != nil || text != exposition {
		t.Fatalf("bad open metrics %q, %v", text, err)
	}

	for _, tc := range []struct {
		status      int
		media, body string
		code        string
	}{
		{503, "application/json", `{"error":{"code":"NOT_CONFIGURED"}}`, "NOT_CONFIGURED"},
		{500, "application/json", `{"error":{"code":"RUNTIME_FAILED"}}`, "RUNTIME_FAILED"},
		{200, "text/html", "<html>private</html>", "INVALID_RESPONSE"},
		{502, "text/plain", "private upstream", "INVALID_RESPONSE"},
	} {
		c := newClient(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", tc.media)
			w.WriteHeader(tc.status)
			io.WriteString(w, tc.body)
		})
		_, err := c.Metrics(ctx, "")
		checkError(t, err, tc.status, tc.code)
	}
}

func TestRequestIDPropagation(t *testing.T) {
	var mu sync.Mutex
	seen := map[string]string{}
	client := newClient(t, func(w http.ResponseWriter, r *http.Request) {
		got := r.Header.Get("X-Request-Id")
		mu.Lock()
		seen[r.URL.Path] = got
		mu.Unlock()
		reply := got
		if reply == "" {
			reply = "11111111-2222-4333-8444-555555555555"
		}
		w.Header().Set("X-Request-Id", reply)
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/run":
			io.WriteString(w, runJSON)
		case "/v1/ask":
			w.WriteHeader(422)
			io.WriteString(w, `{"error":{"code":"INSUFFICIENT_EVIDENCE"}}`)
		case "/readyz":
			io.WriteString(w, `{"status":"ready"}`)
		}
	})
	if client.LastRequestID() != "" {
		t.Fatal("request id before any request")
	}
	var echoed string
	ctx := WithResponseRequestID(WithRequestID(context.Background(), "req_trace-01:abc/2.0"), &echoed)
	if _, err := client.Run(ctx, "A41"); err != nil {
		t.Fatal(err)
	}
	if seen["/v1/run"] != "req_trace-01:abc/2.0" || echoed != "req_trace-01:abc/2.0" || client.LastRequestID() != echoed {
		t.Fatalf("request id not propagated: sent %q, echoed %q, last %q", seen["/v1/run"], echoed, client.LastRequestID())
	}

	// Without WithRequestID no header is sent and the gateway-generated ID is exposed.
	_, err := client.Ask(context.Background(), "returns", "How long?")
	checkError(t, err, 422, "INSUFFICIENT_EVIDENCE")
	if seen["/v1/ask"] != "" || err.(*APIError).RequestID != "11111111-2222-4333-8444-555555555555" {
		t.Fatalf("bad generated id %q on %v", err.(*APIError).RequestID, err)
	}
	if err := client.Readyz(WithRequestID(context.Background(), "probe-9")); err != nil || seen["/readyz"] != "probe-9" || client.LastRequestID() != "probe-9" {
		t.Fatalf("probe request id not propagated: %v", err)
	}

	// Unsafe identifiers never reach the wire.
	before := len(seen)
	for _, bad := range []string{"", "bad id", "<script>", strings.Repeat("x", 129), "a\r\nX-Evil: 1"} {
		_, err := client.Run(WithRequestID(context.Background(), bad), "A41")
		checkError(t, err, 0, "INVALID_INPUT")
	}
	if len(seen) != before {
		t.Fatal("invalid request id reached gateway")
	}
}

func TestUnsafeResponseRequestIDIgnored(t *testing.T) {
	client := newClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Request-Id", "<script>private</script>")
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(403)
		io.WriteString(w, `{"error":{"code":"DENIED"}}`)
	})
	_, err := client.Run(context.Background(), "x")
	checkError(t, err, 403, "DENIED")
	if err.(*APIError).RequestID != "" || client.LastRequestID() != "" {
		t.Fatal("exposed unsafe response request id")
	}
}

func TestConcurrentRequestIDsAreIsolated(t *testing.T) {
	client := newClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Request-Id", r.Header.Get("X-Request-Id"))
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, runJSON)
	})
	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			id := "req-" + strings.Repeat("a", i+1)
			var got string
			ctx := WithResponseRequestID(WithRequestID(context.Background(), id), &got)
			if _, err := client.Run(ctx, "x"); err != nil || got != id {
				t.Errorf("request %d: got %q, %v", i, got, err)
			}
			_ = client.LastRequestID()
		}(i)
	}
	wg.Wait()
}

func TestRequestIDOnStreamError(t *testing.T) {
	client := newClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Request-Id", "stream-7")
		w.Header().Set("Content-Type", "text/event-stream")
		payload, _ := json.Marshal(map[string]any{"error": map[string]string{"code": "DENIED"}})
		io.WriteString(w, statusFrame+"event: error\ndata: "+string(payload)+"\n\n")
	})
	_, err := client.Run(context.Background(), "x", func(string) {})
	checkError(t, err, 200, "DENIED")
	if err.(*APIError).RequestID != "stream-7" {
		t.Fatal("missing request id on stream error")
	}
}
