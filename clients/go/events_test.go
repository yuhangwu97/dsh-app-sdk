package dshapp

import (
	"context"
	"io"
	"net/http"
	"reflect"
	"testing"
)

// Terminal SSE framing must match the browser client: the stream opens with a
// processing status frame, a response is provisional until a clean EOF, and any
// extra frame, stray field or unterminated tail after it is a protocol error.
func TestReadEventsTerminalFrameParity(t *testing.T) {
	const processing = "event: status\ndata: {\"status\":\"processing\"}\n\n"
	const response = "event: response\ndata: " + runJSON + "\n\n"
	const ok = processing + response
	const heartbeat = "event: heartbeat\ndata: {}\n\n"
	for _, tc := range []struct {
		name     string
		body     string
		code     string
		statuses []string
	}{
		{"valid single response", ok, "", []string{"processing"}},
		{"trailing blank lines and comment", ok + "\n\n: note\n", "", []string{"processing"}},
		{"comment before status", ": note\n" + ok, "", []string{"processing"}},
		{"status with extra private field", "event: status\ndata: {\"status\":\"processing\",\"draft\":\"private\"}\n\n" + response, "", []string{"processing"}},
		{"multiline response data", processing + "event: response\ndata: {\"text\":\"ok\",\ndata: \"receipts\":[\"lookup\"],\"executedTools\":[\"lookup\"],\"modelCalls\":2,\"usage\":null}\n\n", "", []string{"processing"}},
		{"heartbeat between frames", processing + heartbeat + response, "", []string{"processing", "heartbeat"}},
		{"extra frame after response", ok + heartbeat, "INVALID_RESPONSE", []string{"processing"}},
		{"extra response after response", ok + response, "INVALID_RESPONSE", []string{"processing"}},
		{"error after response", ok + "event: error\ndata: {\"error\":{\"code\":\"DENIED\"}}\n\n", "INVALID_RESPONSE", []string{"processing"}},
		{"unterminated tail after response", ok + "partial", "INVALID_RESPONSE", []string{"processing"}},
		{"unterminated comment after response", ok + ": note", "INVALID_RESPONSE", []string{"processing"}},
		{"unterminated response frame", processing + "event: response\ndata: " + runJSON + "\n", "INCOMPLETE_STREAM", []string{"processing"}},
		{"missing processing frame", response, "INVALID_RESPONSE", nil},
		{"heartbeat before processing", heartbeat + ok, "INVALID_RESPONSE", nil},
		{"error before processing", "event: error\ndata: {\"error\":{\"code\":\"DENIED\"}}\n\n", "INVALID_RESPONSE", nil},
		{"unknown event before processing", "event: token\ndata: private\n\n", "INVALID_RESPONSE", nil},
		{"second status frame", processing + processing + response, "INVALID_RESPONSE", []string{"processing"}},
		{"status without processing", "event: status\ndata: {\"status\":\"done\"}\n\n", "INVALID_RESPONSE", nil},
		{"heartbeat with extra field", processing + "event: heartbeat\ndata: {\"private\":1}\n\n", "INVALID_RESPONSE", []string{"processing"}},
		{"unknown field", processing + "id: 1\nevent: response\ndata: " + runJSON + "\n\n", "INVALID_RESPONSE", []string{"processing"}},
		{"duplicate event field", processing + "event: heartbeat\nevent: heartbeat\ndata: {}\n\n", "INVALID_RESPONSE", []string{"processing"}},
		{"data without event", processing + "data: {}\n\n", "INVALID_RESPONSE", []string{"processing"}},
		{"event without data", processing + "event: heartbeat\n\n", "INVALID_RESPONSE", []string{"processing"}},
		{"empty stream", "", "INCOMPLETE_STREAM", nil},
		{"status only", processing, "INCOMPLETE_STREAM", []string{"processing"}},
		{"terminal error", processing + "event: error\ndata: {\"error\":{\"code\":\"MEMORY_CONFLICT\",\"message\":\"private\"}}\n\n", "MEMORY_CONFLICT", []string{"processing"}},
		{"terminal error ignores tail", processing + "event: error\ndata: {\"error\":{\"code\":\"MEMORY_CONFLICT\"}}\n\npartial", "MEMORY_CONFLICT", []string{"processing"}},
		{"malformed terminal error", processing + "event: error\ndata: {\"error\":{\"code\":\"private text\"}}\n\n", "INVALID_RESPONSE", []string{"processing"}},
		{"unknown event after processing", processing + "event: token\ndata: private\n\n", "INVALID_RESPONSE", []string{"processing"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := newClient(t, func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				io.WriteString(w, tc.body)
			})
			var statuses []string
			result, err := client.Run(context.Background(), "x", func(status string) {
				if status != "processing" && status != "heartbeat" {
					t.Error("exposed event data")
				}
				statuses = append(statuses, status)
			})
			if !reflect.DeepEqual(statuses, tc.statuses) {
				t.Fatalf("progress events = %v, want %v", statuses, tc.statuses)
			}
			if tc.code == "" {
				if err != nil || result.Text != "ok" || result.ModelCalls != 2 || !reflect.DeepEqual(result.Receipts, []string{"lookup"}) {
					t.Fatalf("valid stream failed: %v, %v", result, err)
				}
				return
			}
			checkError(t, err, 200, tc.code)
			if result.Text != "" {
				t.Fatal("failed request returned partial output")
			}
		})
	}
}

// CR and LF terminators are interchangeable, as in the browser client.
func TestReadEventsLineEndings(t *testing.T) {
	for _, endings := range []struct {
		name string
		sep  string
	}{
		{"LF", "\n"},
		{"CRLF", "\r\n"},
		{"CR", "\r"},
	} {
		t.Run(endings.name, func(t *testing.T) {
			sep := endings.sep
			body := "event: status" + sep + "data: {\"status\":\"processing\"}" + sep + sep +
				"event: heartbeat" + sep + "data: {}" + sep + sep +
				"event: response" + sep + "data: " + runJSON + sep + sep
			client := newClient(t, func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				io.WriteString(w, body)
			})
			var statuses []string
			result, err := client.Run(context.Background(), "x", func(status string) { statuses = append(statuses, status) })
			if err != nil || result.Text != "ok" || !reflect.DeepEqual(statuses, []string{"processing", "heartbeat"}) {
				t.Fatalf("line endings %s failed: %v, %v, %v", endings.name, result, err, statuses)
			}
		})
	}
}
