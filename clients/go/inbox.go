package dshapp

import (
	"context"
	"encoding/json"
	"strings"
	"unicode"
)

const inboxPath = "/v1/inbox"
const inboxRevisionLimit = 128 // UTF-16 code units

// InboxFilter selects a page of approvals. The zero value requests the first
// page of pending items with the server's default limit of 20.
type InboxFilter struct {
	View   string `json:"view,omitempty"` // pending, mine, or handled
	Cursor string `json:"cursor,omitempty"`
	Limit  int    `json:"limit,omitempty"` // 1–100, or zero to omit
}

// InboxDecision submits an explicit review or requests a receipt lookup.
type InboxDecision struct {
	Decision         string `json:"decision"` // approve, reject, or reconcile
	Comment          string `json:"comment,omitempty"`
	ExpectedRevision string `json:"expectedRevision,omitempty"` // Revision of the item the user confirmed
}

// InboxEvent is a history entry. At is a Unix timestamp in milliseconds.
type InboxEvent struct {
	User     string `json:"user"`
	At       int64  `json:"at"`
	Action   string `json:"action"`
	Role     string `json:"role,omitempty"`
	Comment  string `json:"comment,omitempty"`
	Assignee string `json:"assignee,omitempty"`
}

// InboxItem is the gateway's view of one request for the current session.
// A running item with CanResume set awaits an explicit decision to continue.
// Reconcile reads the original receipt for other running items.
type InboxItem struct {
	RunID     string       `json:"runId"`
	Tool      string       `json:"tool"`
	Owner     string       `json:"owner"`
	Message   string       `json:"message"`
	CreatedAt int64        `json:"createdAt"` // Unix milliseconds
	Status    string       `json:"status"`
	Stage     string       `json:"stage,omitempty"`
	CanResume bool         `json:"canResume,omitempty"`
	Overdue   bool         `json:"overdue"`
	Reference string       `json:"reference,omitempty"`
	Assignee  string       `json:"assignee,omitempty"`
	Revision  string       `json:"revision,omitempty"`
	History   []InboxEvent `json:"history"`
}

// InboxPage may contain an empty Items slice even when Cursor is nonempty.
type InboxPage struct {
	Items  []InboxItem `json:"items"`
	Cursor string      `json:"cursor,omitempty"`
}

// ListInbox reads one page. Keep View and Limit when following Cursor.
func (c *Client) ListInbox(ctx context.Context, filter InboxFilter) (InboxPage, error) {
	clearResponseRequestID(ctx)
	if (filter.View != "" && filter.View != "pending" && filter.View != "mine" && filter.View != "handled") ||
		(filter.Cursor != "" && !inboxUUID(filter.Cursor)) || filter.Limit < 0 || filter.Limit > 100 {
		return InboxPage{}, &APIError{Code: "INVALID_INPUT"}
	}
	body := struct {
		Op string `json:"op"`
		InboxFilter
	}{"list", filter}
	return post(ctx, c, inboxPath, body, nil, func(data []byte, page *InboxPage) bool {
		var fields inboxFields
		var items []inboxFields
		limit := filter.Limit
		if limit == 0 {
			limit = 20
		}
		if json.Unmarshal(data, &fields) != nil || fields["error"] != nil ||
			json.Unmarshal(fields["items"], &items) != nil || items == nil || len(items) > limit {
			return false
		}
		if cursor := fields["cursor"]; cursor != nil {
			if json.Unmarshal(cursor, &page.Cursor) != nil || !inboxUUID(page.Cursor) ||
				strings.ToLower(page.Cursor) <= strings.ToLower(filter.Cursor) {
				return false
			}
		}
		seen := make(map[string]bool, len(items))
		page.Items = make([]InboxItem, len(items))
		for i, row := range items {
			item := &page.Items[i]
			if !row.item(item) {
				return false
			}
			id := strings.ToLower(item.RunID)
			if seen[id] {
				return false
			}
			seen[id] = true
		}
		return true
	})
}

// GetInbox reads an original request after submission or a lost response.
func (c *Client) GetInbox(ctx context.Context, runID string) (InboxItem, error) {
	return c.inboxItem(ctx, runID, map[string]string{"op": "get"})
}

// ReviewInbox submits one decision. Check GetInbox if the outcome is unknown.
func (c *Client) ReviewInbox(ctx context.Context, runID string, review InboxDecision) (InboxItem, error) {
	if !inboxDecision(review.Decision) || (review.Comment != "" && !inboxText(review.Comment, 2048)) ||
		(review.ExpectedRevision != "" && !inboxText(review.ExpectedRevision, inboxRevisionLimit)) {
		clearResponseRequestID(ctx)
		return InboxItem{}, &APIError{Code: "INVALID_INPUT"}
	}
	body := map[string]string{"op": "review", "decision": review.Decision}
	if review.Comment != "" {
		body["comment"] = review.Comment
	}
	if review.ExpectedRevision != "" {
		body["expectedRevision"] = review.ExpectedRevision
	}
	return c.inboxItem(ctx, runID, body)
}

// AssignInbox transfers a pending stage to another eligible reviewer.
// Pass the confirmed item's Revision when the server provides it.
func (c *Client) AssignInbox(ctx context.Context, runID, assignee string, expectedRevision ...string) (InboxItem, error) {
	if !inboxText(assignee, 256) {
		clearResponseRequestID(ctx)
		return InboxItem{}, &APIError{Code: "INVALID_INPUT"}
	}
	return c.inboxItem(ctx, runID, map[string]string{"op": "assign", "assignee": assignee}, expectedRevision...)
}

// WithdrawInbox withdraws the current requester's pending request.
// Pass the confirmed item's Revision when the server provides it.
func (c *Client) WithdrawInbox(ctx context.Context, runID string, expectedRevision ...string) (InboxItem, error) {
	return c.inboxItem(ctx, runID, map[string]string{"op": "withdraw"}, expectedRevision...)
}

// GetInboxItem is an alias for GetInbox.
func (c *Client) GetInboxItem(ctx context.Context, runID string) (InboxItem, error) {
	return c.GetInbox(ctx, runID)
}

// ReviewInboxItem is an alias for ReviewInbox.
func (c *Client) ReviewInboxItem(ctx context.Context, runID string, review InboxDecision) (InboxItem, error) {
	return c.ReviewInbox(ctx, runID, review)
}

// AssignInboxItem is an alias for AssignInbox.
func (c *Client) AssignInboxItem(ctx context.Context, runID, assignee string, expectedRevision ...string) (InboxItem, error) {
	return c.AssignInbox(ctx, runID, assignee, expectedRevision...)
}

// WithdrawInboxItem is an alias for WithdrawInbox.
func (c *Client) WithdrawInboxItem(ctx context.Context, runID string, expectedRevision ...string) (InboxItem, error) {
	return c.WithdrawInbox(ctx, runID, expectedRevision...)
}

func (c *Client) inboxItem(ctx context.Context, runID string, body map[string]string, expectedRevision ...string) (InboxItem, error) {
	clearResponseRequestID(ctx)
	if !inboxUUID(runID) || len(expectedRevision) > 1 ||
		(len(expectedRevision) == 1 && !inboxText(expectedRevision[0], inboxRevisionLimit)) {
		return InboxItem{}, &APIError{Code: "INVALID_INPUT"}
	}
	if len(expectedRevision) == 1 {
		body["expectedRevision"] = expectedRevision[0]
	}
	body["runId"] = runID
	return post(ctx, c, inboxPath, body, nil, func(data []byte, item *InboxItem) bool {
		var fields inboxFields
		if json.Unmarshal(data, &fields) != nil || !fields.item(item) || item.RunID != runID {
			return false
		}
		switch body["op"] {
		case "assign":
			return item.Assignee == body["assignee"] && item.Status == "pending_approval"
		case "withdraw":
			return item.Status == "withdrawn"
		}
		return true
	})
}

func inboxUUID(id string) bool {
	// Match the gateway's UUID validator, including its two sentinel values.
	return appRunID.MatchString(id) && (id == "00000000-0000-0000-0000-000000000000" ||
		id == "ffffffff-ffff-ffff-ffff-ffffffffffff" ||
		(id[14] >= '1' && id[14] <= '8' && strings.ContainsRune("89aAbB", rune(id[19]))))
}

func inboxDecision(value string) bool {
	return value == "approve" || value == "reject" || value == "reconcile"
}

func inboxText(value string, limit int) bool {
	return appLength(value, limit) && strings.ContainsFunc(value, func(r rune) bool {
		// Match the gateway's JavaScript non-whitespace check.
		return r != '\ufeff' && (r == '\u0085' || !unicode.IsSpace(r))
	})
}

// Match exact wire keys and distinguish missing optional fields from JSON null.
type inboxFields map[string]json.RawMessage

func (f inboxFields) text(key string, dest *string, limit int) bool {
	return json.Unmarshal(f[key], dest) == nil && inboxText(*dest, limit)
}

func (f inboxFields) optional(key string, dest *string, limit int) bool {
	return f[key] == nil || f.text(key, dest, limit)
}

func (f inboxFields) item(item *InboxItem) bool {
	var history []inboxFields
	if f["error"] != nil ||
		json.Unmarshal(f["runId"], &item.RunID) != nil || !inboxUUID(item.RunID) ||
		json.Unmarshal(f["tool"], &item.Tool) != nil || !toolName.MatchString(item.Tool) ||
		!f.text("owner", &item.Owner, 256) || !f.text("message", &item.Message, 2048) ||
		!decodeAppCount(f["createdAt"], &item.CreatedAt) ||
		json.Unmarshal(f["status"], &item.Status) != nil ||
		json.Unmarshal(f["overdue"], &item.Overdue) != nil || string(f["overdue"]) == "null" ||
		!f.optional("stage", &item.Stage, 256) || !f.optional("reference", &item.Reference, 256) ||
		!f.optional("assignee", &item.Assignee, 256) || !f.optional("revision", &item.Revision, inboxRevisionLimit) ||
		json.Unmarshal(f["history"], &history) != nil || history == nil || len(history) > 128 {
		return false
	}
	switch item.Status {
	case "pending_approval", "running", "completed", "failed", "rejected", "withdrawn":
	default:
		return false
	}
	if resume := f["canResume"]; resume != nil {
		if item.Status != "running" || string(resume) == "null" || json.Unmarshal(resume, &item.CanResume) != nil {
			return false
		}
	}
	item.History = make([]InboxEvent, len(history))
	for i, row := range history {
		event := &item.History[i]
		if !row.text("user", &event.User, 256) ||
			!decodeAppCount(row["at"], &event.At) || json.Unmarshal(row["action"], &event.Action) != nil ||
			(!inboxDecision(event.Action) && event.Action != "assign" && event.Action != "withdraw") ||
			!row.optional("role", &event.Role, 256) || !row.optional("comment", &event.Comment, 2048) ||
			!row.optional("assignee", &event.Assignee, 256) {
			return false
		}
	}
	return true
}
