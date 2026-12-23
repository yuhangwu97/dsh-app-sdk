package dshapp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"unicode/utf8"
)

// The gateway streams control events and exactly one terminal JSON value.
// No raw event payload is passed to caller callbacks.
//
// A stream must open with {"status":"processing"}. Heartbeats may follow. A
// response frame is provisional until EOF: any extra event frame, stray field
// or unterminated tail after it is a protocol error. These rules match the
// browser client's SSE parser so every client rejects the same truncated and
// tampered streams.
func readEvents(ctx context.Context, reader *io.LimitedReader, requestID string, notify ProgressFunc) ([]byte, error) {
	const status = http.StatusOK
	invalid := &APIError{Status: status, Code: "INVALID_RESPONSE", RequestID: requestID}
	oversized := &APIError{Status: status, Code: "RESPONSE_TOO_LARGE", RequestID: requestID}
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 4096), maxResponse+1)
	// Split on CR, LF or CRLF. A final line without a terminator is an
	// unterminated tail, never a frame, and is validated after EOF.
	unterminated := false
	scanner.Split(func(data []byte, eof bool) (int, []byte, error) {
		if end := bytes.IndexAny(data, "\r\n"); end >= 0 {
			n := end + 1
			if data[end] == '\r' {
				if n == len(data) && !eof {
					return 0, nil, nil
				}
				if n < len(data) && data[n] == '\n' {
					n++
				}
			}
			return n, data[:end], nil
		}
		if eof && len(data) > 0 {
			unterminated = true
		}
		return 0, nil, nil
	})
	first, started, hasEvent := true, false, false
	event := ""
	var data strings.Builder
	var result []byte
	for scanner.Scan() {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if reader.N <= 0 {
			return nil, oversized
		}
		line := scanner.Text()
		if first {
			line = strings.TrimPrefix(line, "\uFEFF")
			first = false
		}
		if !utf8.ValidString(line) {
			return nil, invalid
		}
		// Ignore comments anywhere, including before the status frame and after the response.
		if strings.HasPrefix(line, ":") {
			continue
		}
		if line != "" {
			if result != nil {
				return nil, invalid
			}
			field, value, _ := strings.Cut(line, ":")
			value = strings.TrimPrefix(value, " ")
			switch field {
			case "event":
				if hasEvent {
					return nil, invalid
				}
				hasEvent = true
				event = value
			case "data":
				data.WriteString(value)
				data.WriteByte('\n')
			default:
				return nil, invalid
			}
			continue
		}
		if !hasEvent && data.Len() == 0 {
			continue
		}
		if !hasEvent || event == "" || data.Len() == 0 {
			return nil, invalid
		}
		payload := []byte(data.String())
		name := event
		hasEvent = false
		event = ""
		data.Reset()
		if !started {
			if name != "status" {
				return nil, invalid
			}
			var msg map[string]json.RawMessage
			var processing string
			if json.Unmarshal(payload, &msg) != nil || msg == nil ||
				json.Unmarshal(msg["status"], &processing) != nil || processing != "processing" {
				return nil, invalid
			}
			started = true
			notify("processing")
			continue
		}
		switch name {
		case "heartbeat":
			var msg map[string]json.RawMessage
			if json.Unmarshal(payload, &msg) != nil || msg == nil || len(msg) != 0 {
				return nil, invalid
			}
			notify("heartbeat")
		case "response":
			if !json.Valid(payload) {
				return nil, invalid
			}
			result = payload
		case "error":
			return nil, apiError(status, requestID, payload)
		default:
			return nil, invalid
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
	}
	if reader.N <= 0 {
		return nil, oversized
	}
	if err := scanner.Err(); err != nil && err != io.ErrUnexpectedEOF {
		return nil, transportError(ctx, status, requestID, err)
	}
	if result == nil {
		return nil, &APIError{Status: status, Code: "INCOMPLETE_STREAM", RequestID: requestID}
	}
	// The gateway closes after the terminal frame. Validate the tail before exposing success.
	if unterminated || hasEvent || data.Len() > 0 {
		return nil, invalid
	}
	return result, nil
}
