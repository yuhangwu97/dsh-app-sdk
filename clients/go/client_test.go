package dshapp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const runJSON = `{"text":"ok","receipts":["lookup"],"executedTools":["lookup"],"modelCalls":2,"usage":{"inputTokens":8,"outputTokens":2,"totalTokens":10,"cacheReadTokens":0},"trace":"private"}`
const statusFrame = "event: status\ndata: {\"status\":\"processing\",\"draft\":\"private\"}\n\n"

func newClient(t *testing.T, fn http.HandlerFunc) *Client {
	t.Helper()
	server := httptest.NewServer(fn)
	t.Cleanup(server.Close)
	client, err := New(server.URL+"/", "test-session")
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func checkError(t *testing.T, err error, status int, code string) {
	t.Helper()
	var api *APIError
	if !errors.As(err, &api) || api.Status != status || api.Code != code {
		t.Fatalf("expected HTTP %d %s, got %v", status, code, err)
	}
	if strings.Contains(err.Error(), "private") || strings.Contains(err.Error(), "test-session") {
		t.Fatal("error disclosed private input")
	}
}

func TestNew(t *testing.T) {
	for _, base := range []string{"https://gateway.example/api", "http://127.0.0.1", "http://[::1]:8787", "http://localhost:8787"} {
		c, err := New(base, "test-session")
		if err != nil {
			t.Fatal(err)
		}
		if c.http.Timeout <= 0 || strings.Contains(fmt.Sprintf("%v %#v", c, c), "test-session") {
			t.Fatal("unsafe client defaults")
		}
	}
	for _, base := range []string{"", "://", "//localhost", "http://0.0.0.0", "http://example.org", "http://localhost.example.org", "http://127.0.0.1@example.org", "https://user:private@host", "https://host#private", "https://host?key=private", "file:///tmp/gateway"} {
		if _, err := New(base, "test-session"); err == nil || strings.Contains(err.Error(), "private") {
			t.Errorf("invalid URL accepted or disclosed: %s", base)
		}
	}
	for _, session := range []string{"", "Bearer token", "private\r\nX-Header: test", "a=b"} {
		if _, err := New("https://host", session); err == nil || strings.Contains(err.Error(), "private") {
			t.Error("invalid session accepted or disclosed")
		}
	}
}

func TestDemoSessionIsLoopbackOnly(t *testing.T) {
	for _, host := range []string{"localhost", "127.0.0.1", "[::1]"} {
		if _, err := New("https://"+host+":8787", "demo-session"); err != nil {
			t.Fatal(err)
		}
	}
	for _, host := range []string{"gateway.example", "localhost.example", "192.0.2.1", "[2001:db8::1]"} {
		if _, err := New("https://"+host+"/service", "demo-session"); err == nil {
			t.Error("accepted demo session for a non-loopback host")
		}
	}
}

func TestAllRoutesJSONAndEvents(t *testing.T) {
	type exchange struct{ body, result string }
	routes := map[string]exchange{
		"/v1/run":    {`{"input":"A41"}`, runJSON},
		"/v1/chat":   {`{"input":"A41","thread":"one"}`, runJSON},
		"/v1/team":   {`{"input":"A41"}`, runJSON},
		"/v1/search": {`{"query":"returns","limit":1}`, `[{"id":"policy","revision":"1","text":"7 days"}]`},
		"/v1/ask":    {`{"query":"returns","question":"How long?"}`, `{"answer":"7 days","citations":[{"id":"policy","revision":"1"}]}`},
	}
	client := newClient(t, func(w http.ResponseWriter, r *http.Request) {
		want, ok := routes[r.URL.Path]
		if !ok || r.Method != "POST" || r.URL.RawQuery != "" || r.Header.Get("Authorization") != "Bearer test-session" || r.Header.Get("Content-Type") != "application/json" {
			t.Error("unexpected request")
			w.WriteHeader(400)
			return
		}
		var got, expected map[string]any
		if json.NewDecoder(r.Body).Decode(&got) != nil || json.Unmarshal([]byte(want.body), &expected) != nil || !reflect.DeepEqual(got, expected) {
			t.Errorf("wrong request body for %s", r.URL.Path)
		}
		switch r.Header.Get("Accept") {
		case "application/json":
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			io.WriteString(w, want.result)
		case "text/event-stream":
			w.Header().Set("Content-Type", "text/event-stream; charset=UTF-8")
			io.WriteString(w, "\uFEFF: ping\r\n\r\n"+statusFrame)
			w.(http.Flusher).Flush()
			io.WriteString(w, "event: heartbeat\r\ndata: {}\r\n\r\n")
			io.WriteString(w, "event: response\ndata: "+strings.Replace(want.result, ",", ",\ndata: ", 1)+"\n\n")
		default:
			t.Error("bad content negotiation")
		}
	})
	ctx := context.Background()
	for _, stream := range []bool{false, true} {
		var statuses, want []string
		var progress []ProgressFunc
		if stream {
			progress = []ProgressFunc{func(status string) { statuses = append(statuses, status) }}
			for i := 0; i < 5; i++ {
				want = append(want, "processing", "heartbeat")
			}
		}
		checkRun := func(result RunResult, err error) {
			t.Helper()
			if err != nil || result.Text != "ok" || result.ModelCalls != 2 || result.Usage == nil || result.Usage.TotalTokens != 10 ||
				result.Usage.CacheReadTokens == nil || *result.Usage.CacheReadTokens != 0 || !reflect.DeepEqual(result.Receipts, []string{"lookup"}) {
				t.Fatalf("bad run result %v, %v", result, err)
			}
		}
		checkRun(client.Run(ctx, "A41", progress...))
		checkRun(client.Chat(ctx, "one", "A41", progress...))
		checkRun(client.Team(ctx, "A41", progress...))
		rows, err := client.Search(ctx, "returns", 1, progress...)
		if err != nil || !reflect.DeepEqual(rows, []Passage{{ID: "policy", Revision: "1", Text: "7 days"}}) {
			t.Fatalf("bad passages %v, %v", rows, err)
		}
		answer, err := client.Ask(ctx, "returns", "How long?", progress...)
		if err != nil || answer.Answer != "7 days" || !reflect.DeepEqual(answer.Citations, []Citation{{ID: "policy", Revision: "1"}}) {
			t.Fatalf("bad citations %v, %v", answer, err)
		}
		if !reflect.DeepEqual(statuses, want) {
			t.Fatalf("bad progress %v", statuses)
		}
	}
}

func TestInputAndServerDefaults(t *testing.T) {
	var calls atomic.Int32
	client := newClient(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		body, _ := io.ReadAll(r.Body)
		if string(body) != `{"query":"returns"}` {
			t.Error("expected omitted limit")
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, "[]")
	})
	ctx := context.Background()
	rows, err := client.Search(ctx, "returns", 0)
	if err != nil || rows == nil || len(rows) != 0 {
		t.Fatal("valid empty search rejected")
	}
	for _, limit := range []int{-1, 51} {
		_, err = client.Search(ctx, "returns", limit)
		checkError(t, err, 0, "INVALID_INPUT")
	}
	_, err = client.Run(ctx, "x", nil)
	checkError(t, err, 0, "INVALID_INPUT")
	if calls.Load() != 1 {
		t.Fatal("invalid input reached gateway")
	}
}

func TestErrorEnvelopesAndStreamTermination(t *testing.T) {
	for _, tc := range []struct {
		name              string
		status            int
		media, body, code string
	}{
		{"before stream", 403, "application/json", `{"error":{"code":"DENIED","detail":"private"}}`, "DENIED"},
		{"terminal error", 200, "text/event-stream", statusFrame + "event: error\ndata: {\"error\":{\"code\":\"MEMORY_CONFLICT\",\"message\":\"private\"}}\n\n", "MEMORY_CONFLICT"},
		{"unexpected EOF", 200, "text/event-stream", statusFrame, "INCOMPLETE_STREAM"},
		{"unterminated frame", 200, "text/event-stream", statusFrame + "event: response\ndata: " + runJSON + "\n", "INCOMPLETE_STREAM"},
		{"unknown event", 200, "text/event-stream", "event: token\ndata: private\n\n", "INVALID_RESPONSE"},
		{"bad status", 200, "text/event-stream", "event: status\ndata: {\"status\":\"private\"}\n\n", "INVALID_RESPONSE"},
		{"bad result", 200, "text/event-stream", "event: response\ndata: {\"text\":\"private\"}\n\n", "INVALID_RESPONSE"},
		{"untrusted body", 502, "text/html", "private error", "INVALID_RESPONSE"},
		{"bad code", 429, "application/json", `{"error":{"code":"private text"}}`, "INVALID_RESPONSE"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			client := newClient(t, func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				w.Header().Set("Content-Type", tc.media)
				w.WriteHeader(tc.status)
				io.WriteString(w, tc.body)
			})
			result, err := client.Chat(context.Background(), "thread", "private", func(s string) {
				if s != "processing" {
					t.Error("exposed event data")
				}
			})
			checkError(t, err, tc.status, tc.code)
			if result.Text != "" || calls.Load() != 1 {
				t.Fatal("failed request replayed or returned partial output")
			}
		})
	}
}

func TestUnsafeRedirectsNeverFollowed(t *testing.T) {
	var calls atomic.Int32
	destination := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { calls.Add(1) }))
	defer destination.Close()
	for _, status := range []int{301, 302, 303, 307, 308} {
		client := newClient(t, func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, destination.URL+"/private", status)
		})
		_, err := client.Run(context.Background(), "x")
		checkError(t, err, status, "REDIRECT_REFUSED")
	}
	if calls.Load() != 0 {
		t.Fatal("gateway redirect followed")
	}
}

func TestBoundedChunkedResponses(t *testing.T) {
	client := newClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", r.Header.Get("Accept"))
		w.(http.Flusher).Flush()
		io.WriteString(w, strings.Repeat("x", maxResponse+1))
	})
	_, err := client.Run(context.Background(), "x")
	checkError(t, err, 200, "RESPONSE_TOO_LARGE")
	_, err = client.Team(context.Background(), "x", func(string) {})
	checkError(t, err, 200, "RESPONSE_TOO_LARGE")
}

func TestCancelAndDeadline(t *testing.T) {
	client := newClient(t, func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, statusFrame)
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
		case <-time.After(3 * time.Second):
			t.Error("client did not disconnect")
		}
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	_, err := client.Run(ctx, "x", func(string) { cancel() })
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("expected cancellation, got %v", err)
	}
	ctx, stop := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer stop()
	_, err = client.Team(ctx, "x", func(string) {})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected deadline, got %v", err)
	}
}
