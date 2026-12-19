package dshapp

import (
	"context"
	"encoding/json"
	"strings"
	"unicode"
)

const tasksPath = "/v1/tasks"
const maxTaskText = 65_536

// TaskSnapshot is the authenticated owner's view of one task. A pending
// approval has a RunID for the separate review flow. Recovery "review"
// indicates an uncertain operation that should be reconciled, not replayed.
type TaskSnapshot struct {
	TaskID         string `json:"taskId"`
	Status         string `json:"status"`
	Attempt        *int64 `json:"attempt,omitempty"` // nil if no attempt count was reported
	Recovery       string `json:"recovery,omitempty"`
	RunID          string `json:"runId,omitempty"`
	ApprovalStatus string `json:"approvalStatus,omitempty"`
}

// TaskResult contains only the result text released by the host.
type TaskResult struct {
	Text string `json:"text"`
}

type taskAction struct {
	Action  string      `json:"action"`
	TaskID  string      `json:"taskId"`
	Request *AppRequest `json:"request,omitempty"`
}

// StartTask submits one task. If the response is lost, use TaskStatus with
// the original task ID before deciding whether to submit again.
func (c *Client) StartTask(ctx context.Context, taskID string, request AppRequest) (TaskSnapshot, error) {
	return c.taskSnapshot(ctx, taskAction{Action: "start", TaskID: taskID, Request: &request})
}

// TaskStatus reads the current state once, without advancing the task.
func (c *Client) TaskStatus(ctx context.Context, taskID string) (TaskSnapshot, error) {
	return c.taskSnapshot(ctx, taskAction{Action: "status", TaskID: taskID})
}

// CancelTask requests cancellation once. Always inspect the returned state.
func (c *Client) CancelTask(ctx context.Context, taskID string) (TaskSnapshot, error) {
	return c.taskSnapshot(ctx, taskAction{Action: "cancel", TaskID: taskID})
}

func (c *Client) taskSnapshot(ctx context.Context, body taskAction) (TaskSnapshot, error) {
	clearResponseRequestID(ctx)
	if !taskText(body.TaskID, 256) || (body.Request != nil && !validTaskRequest(*body.Request)) {
		return TaskSnapshot{}, &APIError{Code: "INVALID_INPUT"}
	}
	return post(ctx, c, tasksPath, body, nil, func(data []byte, out *TaskSnapshot) bool {
		var fields map[string]json.RawMessage
		return json.Unmarshal(data, &fields) == nil && decodeTask(fields, body.TaskID, out)
	})
}

// TaskResult reads a completed task's projection once. The host must enable
// result reads and authorize the current session again.
func (c *Client) TaskResult(ctx context.Context, taskID string) (TaskResult, error) {
	clearResponseRequestID(ctx)
	if !taskText(taskID, 256) {
		return TaskResult{}, &APIError{Code: "INVALID_INPUT"}
	}
	body := taskAction{Action: "result", TaskID: taskID}
	return post(ctx, c, tasksPath, body, nil, func(data []byte, out *TaskResult) bool {
		var fields, result map[string]json.RawMessage
		var state TaskSnapshot
		return json.Unmarshal(data, &fields) == nil && decodeTask(fields, taskID, &state) &&
			state.Status == "completed" && json.Unmarshal(fields["result"], &result) == nil &&
			result["error"] == nil && json.Unmarshal(result["text"], &out.Text) == nil && taskText(out.Text, maxTaskText)
	})
}

// Match JavaScript trimStart and non-whitespace checks at the gateway.
func taskSpace(r rune) bool {
	return r == '\ufeff' || (r != '\u0085' && unicode.IsSpace(r))
}

func taskText(s string, limit int) bool {
	return len(s) <= 3*limit && appLength(s, limit) && strings.TrimLeftFunc(s, taskSpace) != ""
}

func validTaskRequest(r AppRequest) bool {
	if !taskText(r.Input, maxTaskText) || strings.HasPrefix(strings.TrimLeftFunc(r.Input, taskSpace), "/") ||
		(r.Thread != "" && !taskText(r.Thread, 256)) || (r.Query != "" && !taskText(r.Query, maxTaskText)) {
		return false
	}
	// The host also limits the compact JSON of the nested request in UTF-8 bytes.
	data, err := json.Marshal(r)
	return err == nil && len(data) <= maxTaskText
}

// Decode by exact wire key. Discard all unrelated data, including worker
// payloads, even if the server sends more fields than this client requested.
func decodeTask(fields map[string]json.RawMessage, taskID string, out *TaskSnapshot) bool {
	if fields["error"] != nil || json.Unmarshal(fields["taskId"], &out.TaskID) != nil || out.TaskID != taskID ||
		json.Unmarshal(fields["status"], &out.Status) != nil {
		return false
	}
	if raw := fields["attempt"]; raw != nil {
		out.Attempt = new(int64)
		if !decodeAppCount(raw, out.Attempt) {
			return false
		}
	}
	if raw := fields["recovery"]; raw != nil &&
		(out.Status != "running" || json.Unmarshal(raw, &out.Recovery) != nil || out.Recovery != "review") {
		return false
	}
	if out.Status == "pending_approval" {
		if json.Unmarshal(fields["runId"], &out.RunID) != nil || !taskText(out.RunID, 256) {
			return false
		}
	} else if fields["runId"] != nil {
		return false
	}
	if raw := fields["approvalStatus"]; raw != nil &&
		(json.Unmarshal(raw, &out.ApprovalStatus) != nil || out.ApprovalStatus == "") {
		return false
	}
	switch out.Status {
	case "queued", "running", "cancelled":
		return out.ApprovalStatus == ""
	case "pending_approval":
		return out.ApprovalStatus == "" || out.ApprovalStatus == "running"
	case "completed":
		return out.ApprovalStatus == "" || out.ApprovalStatus == "completed"
	case "failed":
		return out.ApprovalStatus == "" || out.ApprovalStatus == "failed" || out.ApprovalStatus == "rejected"
	}
	return false
}
