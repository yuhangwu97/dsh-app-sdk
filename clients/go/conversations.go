package dshapp

import (
	"context"
	"encoding/json"
	"regexp"
	"slices"
	"strings"
)

const conversationsPath = "/v1/conversations"
const conversationLimit = 32

var conversationTurnID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)

// ConversationList is the current user's recent thread IDs.
type ConversationList struct {
	Threads []string `json:"threads"`
}

// ConversationSnapshot is the authorized view of a thread at the time of the call.
type ConversationSnapshot struct {
	Thread string             `json:"thread"`
	Turns  []ConversationTurn `json:"turns"`
}

// ConversationTurn contains the public state of one turn.
type ConversationTurn struct {
	ID        string                `json:"id"`
	Input     string                `json:"input"`
	Status    string                `json:"status"`
	Text      string                `json:"text"`
	Question  *ConversationQuestion `json:"question,omitempty"`
	Cards     []ChatCard            `json:"cards,omitempty"`
	RunID     string                `json:"runId,omitempty"`
	TaskID    string                `json:"taskId,omitempty"`
	Citations []Citation            `json:"citations,omitempty"`
	Approval  *ConversationApproval `json:"approval,omitempty"`
	Receipt   *ConversationReceipt  `json:"receipt,omitempty"`
	Metering  *ConversationMetering `json:"metering,omitempty"`
}

// ConversationApproval describes the current approval state and next action.
type ConversationApproval struct {
	Status     string `json:"status"`
	NextAction string `json:"nextAction"`
	CanResume  bool   `json:"canResume"`
}

// ConversationReceipt records the outcome of a completed or finally failed approval.
type ConversationReceipt struct {
	Status    string `json:"status"`
	Reference string `json:"reference,omitempty"`
	Digest    string `json:"digest,omitempty"`
	Target    string `json:"target,omitempty"`
	Code      string `json:"code,omitempty"`
}

// ConversationMetering reports model usage and budget for a turn.
type ConversationMetering struct {
	RequestID string              `json:"requestId"`
	Model     string              `json:"model"`
	Usage     *Usage              `json:"usage,omitempty"`
	Budget    *ConversationBudget `json:"budget,omitempty"`
}

// ConversationBudget reports an amount in millionths of CNY.
// A definitively unsent request has a billed amount of zero.
type ConversationBudget struct {
	Status string `json:"status"`
	Amount int64  `json:"amount"`
}

type conversationAction struct {
	Op         string               `json:"op"`
	Thread     string               `json:"thread,omitempty"`
	TurnID     string               `json:"turnId,omitempty"`
	Input      string               `json:"input,omitempty"`
	QuestionID string               `json:"questionId,omitempty"`
	Answers    *ConversationAnswers `json:"answers,omitempty"`
	Owner      string               `json:"owner,omitempty"`
	Decision   string               `json:"decision,omitempty"`
}

// ListConversations reads up to 32 recent threads visible to the current user.
func (c *Client) ListConversations(ctx context.Context) (ConversationList, error) {
	return post(ctx, c, conversationsPath, conversationAction{Op: "list"}, nil, func(data []byte, out *ConversationList) bool {
		var fields inboxFields
		if json.Unmarshal(data, &fields) != nil || fields["error"] != nil ||
			json.Unmarshal(fields["threads"], &out.Threads) != nil || out.Threads == nil || len(out.Threads) > conversationLimit {
			return false
		}
		for i, thread := range out.Threads {
			if !inboxText(thread, 128) || slices.Contains(out.Threads[:i], thread) {
				return false
			}
		}
		return true
	})
}

// ReadConversation recovers the original thread after a lost response or conflict.
func (c *Client) ReadConversation(ctx context.Context, thread string) (ConversationSnapshot, error) {
	return c.conversationSnapshot(ctx, conversationAction{Op: "read", Thread: thread})
}

// ReadConversationTurn requests only the original turn, without replaying a write.
// A nil turn and nil error mean the turn was absent from the authorized snapshot.
// This does not establish whether a previous write took effect.
func (c *Client) ReadConversationTurn(ctx context.Context, thread, turnID string) (*ConversationTurn, error) {
	if !conversationTurnID.MatchString(turnID) {
		clearResponseRequestID(ctx)
		return nil, &APIError{Code: "INVALID_INPUT"}
	}
	snapshot, err := c.conversationSnapshot(ctx, conversationAction{Op: "read", Thread: thread, TurnID: turnID})
	if err != nil || len(snapshot.Turns) == 0 {
		return nil, err
	}
	return &snapshot.Turns[0], nil
}

// SendConversation submits one turn with a caller-generated ID. Save that ID
// before sending and use ReadConversationTurn if the result is uncertain.
func (c *Client) SendConversation(ctx context.Context, thread, turnID, input string) (ConversationSnapshot, error) {
	return c.conversationSnapshot(ctx, conversationAction{Op: "send", Thread: thread, TurnID: turnID, Input: input})
}

// AnswerConversation submits answers for the current question once. The server
// checks that the question is still active and validates the answers against it.
func (c *Client) AnswerConversation(ctx context.Context, thread, turnID, questionID string, answers ConversationAnswers) (ConversationSnapshot, error) {
	return c.conversationSnapshot(ctx, conversationAction{
		Op: "answer", Thread: thread, TurnID: turnID, QuestionID: questionID, Answers: &answers,
	})
}

// CancelConversation requests cancellation of the original turn once.
func (c *Client) CancelConversation(ctx context.Context, thread, turnID string) (ConversationSnapshot, error) {
	return c.conversationSnapshot(ctx, conversationAction{Op: "cancel", Thread: thread, TurnID: turnID})
}

// ReviewConversation submits a decision from a separate authorized reviewer
// session. Owner is the applicant. The response contains an empty Turns slice.
func (c *Client) ReviewConversation(ctx context.Context, thread, turnID, owner, decision string) (ConversationSnapshot, error) {
	return c.conversationSnapshot(ctx, conversationAction{
		Op: "review", Thread: thread, TurnID: turnID, Owner: owner, Decision: decision,
	})
}

func (c *Client) conversationSnapshot(ctx context.Context, action conversationAction) (ConversationSnapshot, error) {
	clearResponseRequestID(ctx)
	if !inboxText(action.Thread, 128) || (action.Op != "read" && !conversationTurnID.MatchString(action.TurnID)) ||
		(action.Op == "send" && !validConversationInput(action.Input)) ||
		(action.Op == "answer" && (!inboxUUID(action.QuestionID) || !validConversationAnswers(*action.Answers))) ||
		(action.Op == "review" && (!inboxText(action.Owner, 128) || !inboxDecision(action.Decision))) {
		return ConversationSnapshot{}, &APIError{Code: "INVALID_INPUT"}
	}
	return post(ctx, c, conversationsPath, action, nil, func(data []byte, out *ConversationSnapshot) bool {
		var fields inboxFields
		var turns []inboxFields
		if json.Unmarshal(data, &fields) != nil || fields["error"] != nil ||
			json.Unmarshal(fields["thread"], &out.Thread) != nil || out.Thread != action.Thread ||
			json.Unmarshal(fields["turns"], &turns) != nil || turns == nil || len(turns) > conversationLimit ||
			(action.Op == "review" && len(turns) != 0) {
			return false
		}
		out.Turns = make([]ConversationTurn, len(turns))
		seen := make(map[string]bool, len(turns))
		for i, fields := range turns {
			turn := &out.Turns[i]
			if !decodeConversationTurn(fields, c.cards, turn) || seen[turn.ID] {
				return false
			}
			if action.Op == "send" && turn.ID == action.TurnID && turn.Input != action.Input {
				return false
			}
			seen[turn.ID] = true
		}
		if action.Op == "read" {
			return action.TurnID == "" || len(turns) == 0 || (len(turns) == 1 && seen[action.TurnID])
		}
		return action.Op == "review" || seen[action.TurnID]
	})
}

func validConversationInput(input string) bool {
	return inboxText(input, 4096) && !strings.HasPrefix(strings.TrimLeftFunc(input, taskSpace), "/")
}

func decodeConversationTurn(fields inboxFields, cardsEnabled bool, turn *ConversationTurn) bool {
	if json.Unmarshal(fields["id"], &turn.ID) != nil || !conversationTurnID.MatchString(turn.ID) ||
		json.Unmarshal(fields["input"], &turn.Input) != nil || !validConversationInput(turn.Input) ||
		json.Unmarshal(fields["text"], &turn.Text) != nil || string(fields["text"]) == "null" ||
		json.Unmarshal(fields["status"], &turn.Status) != nil {
		return false
	}
	switch turn.Status {
	case "waiting_input":
		turn.Question = new(ConversationQuestion)
		if !decodeConversationQuestion(fields["question"], turn.Question) {
			return false
		}
	case "running", "pending_approval", "completed", "cancelled", "failed", "rejected":
		// Older snapshots can retain a question after the turn leaves waiting_input.
	default:
		return false
	}
	if raw := fields["runId"]; raw != nil && (json.Unmarshal(raw, &turn.RunID) != nil || !inboxUUID(turn.RunID)) {
		return false
	}
	if raw := fields["taskId"]; raw != nil && !decodeConversationReference(raw, &turn.TaskID) {
		return false
	}
	if !decodeConversationApprovalAndReceipt(fields, turn) {
		return false
	}
	if raw := fields["metering"]; raw != nil {
		turn.Metering = new(ConversationMetering)
		if !decodeConversationMetering(raw, turn.Metering) {
			return false
		}
	}
	if cardsEnabled {
		var ok bool
		if turn.Cards, ok = decodeCards(fields["cards"], nil); !ok {
			return false
		}
	}
	if raw := fields["citations"]; raw != nil {
		var citations []inboxFields
		if json.Unmarshal(raw, &citations) != nil || citations == nil {
			return false
		}
		turn.Citations = make([]Citation, len(citations))
		for i, fields := range citations {
			ref := &turn.Citations[i]
			if !decodeConversationReference(fields["id"], &ref.ID) || !decodeConversationReference(fields["revision"], &ref.Revision) {
				return false
			}
		}
	}
	return true
}

func decodeConversationReference(raw json.RawMessage, out *string) bool {
	return json.Unmarshal(raw, out) == nil && strings.TrimLeftFunc(*out, taskSpace) != ""
}

func decodeConversationApprovalAndReceipt(fields inboxFields, turn *ConversationTurn) bool {
	receipt := fields["receipt"]
	if raw := fields["approval"]; raw != nil {
		turn.Approval = new(ConversationApproval)
		if turn.RunID == "" || !decodeConversationApproval(raw, turn.Status, turn.Approval) {
			return false
		}
		switch turn.Approval.Status {
		case "completed", "failed_final":
			turn.Receipt = new(ConversationReceipt)
			return decodeConversationReceipt(receipt, turn.Approval.Status, turn.Receipt)
		}
	}
	return receipt == nil
}

func decodeConversationApproval(raw json.RawMessage, turnStatus string, out *ConversationApproval) bool {
	var fields inboxFields
	if json.Unmarshal(raw, &fields) != nil ||
		json.Unmarshal(fields["status"], &out.Status) != nil ||
		json.Unmarshal(fields["nextAction"], &out.NextAction) != nil ||
		json.Unmarshal(fields["canResume"], &out.CanResume) != nil || string(fields["canResume"]) == "null" {
		return false
	}
	switch out.Status {
	case "pending":
		return turnStatus == "pending_approval" && out.NextAction == "review" && !out.CanResume
	case "approved":
		return turnStatus == "pending_approval" && out.NextAction == "resume" && out.CanResume
	case "reconciling":
		return turnStatus == "pending_approval" && out.NextAction == "reconcile" && !out.CanResume
	case "completed", "rejected":
		return turnStatus == out.Status && out.NextAction == "none" && !out.CanResume
	case "failed_final":
		return turnStatus == "failed" && out.NextAction == "none" && !out.CanResume
	}
	return false
}

func decodeConversationReceipt(raw json.RawMessage, status string, out *ConversationReceipt) bool {
	var fields inboxFields
	if json.Unmarshal(raw, &fields) != nil || json.Unmarshal(fields["status"], &out.Status) != nil || out.Status != status {
		return false
	}
	if status == "completed" {
		return fields["code"] == nil && fields.optional("reference", &out.Reference, 1024) &&
			fields.optional("digest", &out.Digest, 1024) && fields.optional("target", &out.Target, 1024)
	}
	return fields["reference"] == nil && fields["digest"] == nil && fields["target"] == nil &&
		fields.optional("code", &out.Code, 1024)
}

func decodeConversationMetering(raw json.RawMessage, out *ConversationMetering) bool {
	var fields inboxFields
	if json.Unmarshal(raw, &fields) != nil || !fields.text("requestId", &out.RequestID, 128) ||
		!fields.text("model", &out.Model, 128) {
		return false
	}
	if usage := fields["usage"]; usage != nil {
		out.Usage = new(Usage)
		if !decodeConversationUsage(usage, out.Usage) {
			return false
		}
	}
	if budget := fields["budget"]; budget != nil {
		var fields inboxFields
		out.Budget = new(ConversationBudget)
		if json.Unmarshal(budget, &fields) != nil || json.Unmarshal(fields["status"], &out.Budget.Status) != nil ||
			!decodeAppCount(fields["amount"], &out.Budget.Amount) {
			return false
		}
		switch out.Budget.Status {
		case "held", "estimated", "billed":
		default:
			return false
		}
	}
	return true
}

func decodeConversationUsage(raw json.RawMessage, out *Usage) bool {
	var fields inboxFields
	if json.Unmarshal(raw, &fields) != nil || !decodeAppCount(fields["inputTokens"], &out.InputTokens) ||
		!decodeAppCount(fields["outputTokens"], &out.OutputTokens) || !decodeAppCount(fields["totalTokens"], &out.TotalTokens) ||
		out.TotalTokens != out.InputTokens+out.OutputTokens {
		return false
	}
	if cacheRead := fields["cacheReadTokens"]; string(cacheRead) != "null" {
		out.CacheReadTokens = new(int64)
		return decodeAppCount(cacheRead, out.CacheReadTokens) && *out.CacheReadTokens <= out.InputTokens
	}
	return true
}
