package dshapp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"strings"
	"unicode/utf8"
)

// A composed response is provisional until EOF. A second frame, a partial
// tail or a failed read must never turn into a successful business result.
func readAppEvents(ctx context.Context, reader *io.LimitedReader, id string, notify AppEventFunc, preview *string) ([]byte, error) {
	invalid := &APIError{Status: 200, Code: "INVALID_RESPONSE", RequestID: id}
	oversized := &APIError{Status: 200, Code: "RESPONSE_TOO_LARGE", RequestID: id}
	incomplete := &APIError{Status: 200, Code: "INCOMPLETE_STREAM", RequestID: id}
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 4096), maxResponse+1)
	// Split CR, LF and CRLF without interpreting an unterminated line as a frame.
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
			return 0, nil, invalid
		}
		return 0, nil, nil
	})
	first, started := true, false
	var event string
	var data, text strings.Builder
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
				if event != "" || value == "" {
					return nil, invalid
				}
				event = value
			case "data":
				data.WriteString(value)
				data.WriteByte('\n')
			default:
				return nil, invalid
			}
			continue
		}
		if event == "" && data.Len() == 0 {
			continue
		}
		if event == "" || data.Len() == 0 || (!started && event != "status") {
			return nil, invalid
		}
		payload := []byte(data.String())
		switch event {
		case "status":
			var msg map[string]json.RawMessage
			var status string
			if started || json.Unmarshal(payload, &msg) != nil ||
				json.Unmarshal(msg["status"], &status) != nil || status != "processing" {
				return nil, invalid
			}
			started = true
			notify(AppEvent{Type: "run.start"})
		case "heartbeat":
			var msg map[string]json.RawMessage
			if json.Unmarshal(payload, &msg) != nil || msg == nil || len(msg) != 0 {
				return nil, invalid
			}
		case "progress":
			var msg map[string]json.RawMessage
			var part AppEvent
			if json.Unmarshal(payload, &msg) != nil || json.Unmarshal(msg["type"], &part.Type) != nil {
				return nil, invalid
			}
			switch part.Type {
			case "knowledge.search":
			case "text.delta":
				if json.Unmarshal(msg["text"], &part.Text) != nil || part.Text == "" {
					return nil, invalid
				}
				text.WriteString(part.Text)
			case "tool.start", "tool.result":
				if json.Unmarshal(msg["name"], &part.Name) != nil || !toolName.MatchString(part.Name) {
					return nil, invalid
				}
			default:
				return nil, invalid
			}
			notify(part)
		case "response":
			result = payload
		case "error":
			return nil, appFailure(200, id, payload)
		default:
			return nil, invalid
		}
		event = ""
		data.Reset()
	}
	if reader.N <= 0 {
		return nil, oversized
	}
	if err := scanner.Err(); err != nil {
		if err == invalid && result != nil {
			return nil, invalid
		}
		if err != invalid && err != io.ErrUnexpectedEOF {
			return nil, transportError(ctx, 200, id, err)
		}
		return nil, incomplete
	}
	if result == nil {
		return nil, incomplete
	}
	*preview = text.String()
	return result, nil
}
