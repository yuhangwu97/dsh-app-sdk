package dshapp

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"unicode/utf16"
	"unicode/utf8"
)

// AppRequest calls one application configured by the host. Empty optional fields
// are omitted. Thread is required with memory, Query is only valid with knowledge.
type AppRequest struct {
	Input  string `json:"input"`
	Thread string `json:"thread,omitempty"`
	Query  string `json:"query,omitempty"`
}

type CompletedRun struct {
	Text       string     `json:"text"`
	Cards      []ChatCard `json:"cards,omitempty"`
	Citations  []Citation `json:"citations"`
	Receipts   []string   `json:"receipts"`
	ModelCalls int64      `json:"modelCalls"`
	Usage      *Usage     `json:"usage"`
}

type AppApproval struct {
	Tool    string `json:"tool"`
	Message string `json:"message"`
}

type PendingApproval struct {
	RunID    string      `json:"runId"`
	Approval AppApproval `json:"approval"`
}

// AppOutcome has exactly one non-nil branch on success, selected by Status.
type AppOutcome struct {
	Status           string `json:"status"`
	*CompletedRun           // completed
	*PendingApproval        // pending_approval
}

// AppEvent contains only the public fields for Type. Usage may be nil even
// on a usage event. Treat referenced values as read-only.
type AppEvent struct {
	Type       string
	Text       string
	Name       string
	Citation   *Citation
	Usage      *Usage
	ModelCalls int64
	Result     *AppOutcome
	Code       string
	Status     int
	RequestID  string
}

type AppEventFunc func(AppEvent)

// RunApp sends one POST /v1/app. Supply one synchronous callback for SSE.
// A run.error event also returns the error to the caller. Never retry an
// interrupted write without first reconciling the original operation.
func (c *Client) RunApp(ctx context.Context, request AppRequest, onEvent ...AppEventFunc) (AppOutcome, error) {
	clearResponseRequestID(ctx)
	if len(onEvent) > 1 || (len(onEvent) == 1 && onEvent[0] == nil) {
		return AppOutcome{}, &APIError{Code: "INVALID_INPUT"}
	}
	var stream streamReader
	var notify AppEventFunc
	var preview string
	if len(onEvent) == 1 {
		notify = onEvent[0]
		stream = func(reader *io.LimitedReader, id string) ([]byte, error) {
			return readAppEvents(ctx, reader, id, notify, &preview)
		}
	}
	var result AppOutcome
	var err error
	if !utf8.ValidString(request.Input) || !nonempty(request.Input) ||
		(request.Query != "" && (!utf8.ValidString(request.Query) || !nonempty(request.Query))) ||
		(request.Thread != "" && (!nonempty(request.Thread) || !appLength(request.Thread, 256))) {
		err = &APIError{Code: "INVALID_INPUT"}
	} else {
		result, err = post(ctx, c, "/v1/app", request, stream, func(data []byte, out *AppOutcome) bool {
			return decodeApp(data, out, c.cards) && (preview == "" || (out.CompletedRun != nil && out.Text == preview))
		})
	}
	if notify != nil {
		if err != nil {
			event := AppEvent{Type: "run.error", Code: "CLIENT_ABORTED"}
			var api *APIError
			if errors.As(err, &api) {
				event.Code, event.Status, event.RequestID = api.Code, api.Status, api.RequestID
			} else if errors.Is(err, context.DeadlineExceeded) {
				event.Code = "TIMEOUT"
			}
			notify(event)
		} else if result.PendingApproval != nil {
			notify(AppEvent{Type: "approval.required", Result: &result})
		} else {
			if preview == "" {
				notify(AppEvent{Type: "text.delta", Text: result.Text})
			}
			for i := range result.Citations {
				notify(AppEvent{Type: "citation", Citation: &result.Citations[i]})
			}
			notify(AppEvent{Type: "usage", Usage: result.Usage, ModelCalls: result.ModelCalls})
			notify(AppEvent{Type: "run.finish", Result: &result})
		}
	}
	return result, err
}

// The host measures string limits in UTF-16 code units.
func appLength(text string, limit int) bool {
	return utf8.ValidString(text) && len(utf16.Encode([]rune(text))) <= limit
}

var appRunID = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

const maxAppCount = 1<<53 - 1

// Decode by exact wire key. In particular, a missing usage or cacheReadTokens
// field is not the same as an explicit JSON null.
func decodeApp(data []byte, out *AppOutcome, cardsEnabled bool) bool {
	var fields map[string]json.RawMessage
	if json.Unmarshal(data, &fields) != nil || fields["error"] != nil || fields["answer"] != nil ||
		json.Unmarshal(fields["status"], &out.Status) != nil {
		return false
	}
	switch out.Status {
	case "pending_approval":
		pending := new(PendingApproval)
		var approval map[string]json.RawMessage
		if json.Unmarshal(fields["runId"], &pending.RunID) != nil || !appRunID.MatchString(pending.RunID) ||
			json.Unmarshal(fields["approval"], &approval) != nil ||
			json.Unmarshal(approval["tool"], &pending.Approval.Tool) != nil || !toolName.MatchString(pending.Approval.Tool) ||
			json.Unmarshal(approval["message"], &pending.Approval.Message) != nil ||
			!nonempty(pending.Approval.Message) || !appLength(pending.Approval.Message, 2048) {
			return false
		}
		out.PendingApproval = pending
		return true
	case "completed":
		run := new(CompletedRun)
		var citations []map[string]json.RawMessage
		if json.Unmarshal(fields["text"], &run.Text) != nil || !nonempty(run.Text) ||
			json.Unmarshal(fields["receipts"], &run.Receipts) != nil || run.Receipts == nil ||
			json.Unmarshal(fields["modelCalls"], &run.ModelCalls) != nil || run.ModelCalls < 1 || run.ModelCalls > maxAppCount ||
			json.Unmarshal(fields["citations"], &citations) != nil || citations == nil {
			return false
		}
		for _, name := range run.Receipts {
			if !toolName.MatchString(name) {
				return false
			}
		}
		run.Citations = make([]Citation, len(citations))
		for i, ref := range citations {
			citation := &run.Citations[i]
			if json.Unmarshal(ref["id"], &citation.ID) != nil || !nonempty(citation.ID) ||
				json.Unmarshal(ref["revision"], &citation.Revision) != nil || !nonempty(citation.Revision) {
				return false
			}
		}
		if string(fields["usage"]) != "null" {
			var counts map[string]json.RawMessage
			if json.Unmarshal(fields["usage"], &counts) != nil {
				return false
			}
			run.Usage = new(Usage)
			if !decodeAppCount(counts["inputTokens"], &run.Usage.InputTokens) ||
				!decodeAppCount(counts["outputTokens"], &run.Usage.OutputTokens) ||
				!decodeAppCount(counts["totalTokens"], &run.Usage.TotalTokens) {
				return false
			}
			if string(counts["cacheReadTokens"]) != "null" {
				run.Usage.CacheReadTokens = new(int64)
				if !decodeAppCount(counts["cacheReadTokens"], run.Usage.CacheReadTokens) {
					return false
				}
			}
		}
		if cardsEnabled {
			run.Cards, _ = decodeCards(fields["cards"], run.Receipts)
		}
		out.CompletedRun = run
		return true
	}
	return false
}

func decodeAppCount(raw json.RawMessage, count *int64) bool {
	return string(raw) != "null" && json.Unmarshal(raw, count) == nil && *count >= 0 && *count <= maxAppCount
}

func appFailure(status int, id string, data []byte) error {
	var payload map[string]json.RawMessage
	var details map[string]json.RawMessage
	var code string
	if utf8.Valid(data) && json.Unmarshal(data, &payload) == nil && json.Unmarshal(payload["error"], &details) == nil &&
		json.Unmarshal(details["code"], &code) == nil {
		switch code {
		case "INVALID_INPUT", "UNAUTHORIZED", "DENIED", "NOT_FOUND", "METHOD_NOT_ALLOWED",
			"BODY_TOO_LARGE", "UNSUPPORTED_MEDIA_TYPE", "MEMORY_CONFLICT", "REVISION_CONFLICT",
			"INSUFFICIENT_EVIDENCE", "TENANT_BUSY", "QUOTA_EXCEEDED", "RUNTIME_FAILED",
			"INVALID_OUTPUT", "MODEL_UNAVAILABLE", "MISSING_RECEIPT", "MODEL_LIMIT",
			"DELEGATION_LIMIT", "TOOL_FAILED", "NOT_CONFIGURED", "ABORTED", "TIMEOUT":
			return &APIError{Status: status, Code: code, RequestID: id}
		}
	}
	return &APIError{Status: status, Code: "INVALID_RESPONSE", RequestID: id}
}
