package dshapp

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"unicode/utf8"
)

// The gateway streams control events and exactly one terminal JSON value.
// No raw event payload is passed to caller callbacks.
func readEvents(ctx context.Context, reader *io.LimitedReader, requestID string, notify ProgressFunc) ([]byte, error) {
	const status = http.StatusOK
	invalid := &APIError{Status: status, Code: "INVALID_RESPONSE", RequestID: requestID}
	oversized := &APIError{Status: status, Code: "RESPONSE_TOO_LARGE", RequestID: requestID}
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 4096), maxResponse+1)
	var event string
	var data strings.Builder
	first := true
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
		if line != "" {
			field, v, _ := strings.Cut(line, ":")
			v = strings.TrimPrefix(v, " ")
			switch field {
			case "event":
				event = v
			case "data":
				data.WriteString(v)
				data.WriteByte('\n')
			}
			continue
		}
		// Ignore comments and keep-alives.
		if event == "" && data.Len() == 0 {
			continue
		}
		payload := []byte(data.String())
		switch event {
		case "status":
			var msg struct {
				Status string `json:"status"`
			}
			if json.Unmarshal(payload, &msg) != nil || msg.Status != "processing" {
				return nil, invalid
			}
			notify("processing")
		case "heartbeat":
			var msg struct{}
			if json.Unmarshal(payload, &msg) != nil {
				return nil, invalid
			}
			notify("heartbeat")
		case "response":
			return payload, nil
		case "error":
			return nil, apiError(status, requestID, payload)
		default:
			return nil, invalid
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		event = ""
		data.Reset()
	}
	if reader.N <= 0 {
		return nil, oversized
	}
	if err := scanner.Err(); err != nil && err != io.ErrUnexpectedEOF {
		return nil, transportError(ctx, status, requestID, err)
	}
	return nil, &APIError{Status: status, Code: "INCOMPLETE_STREAM", RequestID: requestID}
}
