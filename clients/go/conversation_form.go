package dshapp

import (
	"encoding/json"
	"slices"
	"strings"
	"time"
)

const (
	conversationFieldLimit  = 16
	conversationOptionLimit = 32
	conversationLabelLimit  = 512
)

// ConversationQuestion is the active form for a turn waiting for input.
type ConversationQuestion struct {
	ID     string          `json:"id"`
	Title  string          `json:"title"`
	Fields []QuestionField `json:"fields"`
}

// QuestionField describes one input, with Options for select and multiselect.
type QuestionField struct {
	Name     string           `json:"name"`
	Label    string           `json:"label"`
	Type     string           `json:"type"`
	Required bool             `json:"required,omitempty"`
	Options  []QuestionOption `json:"options,omitempty"`
}

// QuestionOption pairs a submitted value with its display label.
type QuestionOption struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

// ConversationAnswers maps field names to strings or slices of strings.
// Omit empty optional fields and use an empty map for a form with no answers.
type ConversationAnswers map[string]any

// ValidateAnswers checks input against this question locally. The gateway
// remains responsible for authorization and checking the current question.
func (q ConversationQuestion) ValidateAnswers(answers ConversationAnswers) error {
	invalid := &APIError{Code: "INVALID_INPUT"}
	if !validConversationAnswers(answers) {
		return invalid
	}
	for name := range answers {
		if !slices.ContainsFunc(q.Fields, func(field QuestionField) bool { return field.Name == name }) {
			return invalid
		}
	}
	for _, field := range q.Fields {
		if !field.accepts(answers[field.Name]) {
			return invalid
		}
	}
	return nil
}

func validConversationAnswers(answers ConversationAnswers) bool {
	if answers == nil || len(answers) > conversationFieldLimit {
		return false
	}
	for name, value := range answers {
		if !cardKey(name) {
			return false
		}
		switch value := value.(type) {
		case string:
			if value != "" && !inboxText(value, 2048) {
				return false
			}
		case []string:
			if value == nil || len(value) > conversationOptionLimit {
				return false
			}
			for i, item := range value {
				if !inboxText(item, conversationLabelLimit) || slices.Contains(value[:i], item) {
					return false
				}
			}
		default:
			return false
		}
	}
	return true
}

func (f QuestionField) accepts(value any) bool {
	allowed := func(value string) bool {
		return slices.ContainsFunc(f.Options, func(option QuestionOption) bool { return option.Value == value })
	}
	switch value := value.(type) {
	case nil:
		return !f.Required
	case []string:
		if len(value) == 0 {
			return !f.Required
		}
		if f.Type != "multiselect" {
			return false
		}
		for _, item := range value {
			if !allowed(item) {
				return false
			}
		}
		return true
	case string:
		if value == "" {
			return !f.Required
		}
		switch f.Type {
		case "text", "textarea":
			return true
		case "select":
			return allowed(value)
		case "date":
			_, err := time.Parse(time.DateOnly, value)
			return err == nil
		case "confirm":
			return value == "true"
		case "file":
			return appLength(value, 256) && !strings.HasPrefix(strings.ToLower(strings.TrimLeftFunc(value, taskSpace)), "data:")
		}
	}
	return false
}

func decodeConversationQuestion(raw json.RawMessage, question *ConversationQuestion) bool {
	var fields inboxFields
	var rows []inboxFields
	if json.Unmarshal(raw, &fields) != nil ||
		json.Unmarshal(fields["id"], &question.ID) != nil || !inboxUUID(question.ID) ||
		!fields.text("title", &question.Title, conversationLabelLimit) ||
		json.Unmarshal(fields["fields"], &rows) != nil || len(rows) == 0 || len(rows) > conversationFieldLimit {
		return false
	}
	question.Fields = make([]QuestionField, len(rows))
	seen := make(map[string]bool, len(rows))
	for i, row := range rows {
		field := &question.Fields[i]
		if !decodeQuestionField(row, field) || seen[field.Name] {
			return false
		}
		seen[field.Name] = true
	}
	return true
}

func decodeQuestionField(fields inboxFields, field *QuestionField) bool {
	if json.Unmarshal(fields["name"], &field.Name) != nil || !cardKey(field.Name) ||
		!fields.text("label", &field.Label, conversationLabelLimit) || json.Unmarshal(fields["type"], &field.Type) != nil {
		return false
	}
	if raw := fields["required"]; raw != nil && (string(raw) == "null" || json.Unmarshal(raw, &field.Required) != nil) {
		return false
	}
	switch field.Type {
	case "text", "textarea", "date", "confirm", "file":
		return fields["options"] == nil
	case "select", "multiselect":
		var options []inboxFields
		if json.Unmarshal(fields["options"], &options) != nil || len(options) == 0 || len(options) > conversationOptionLimit {
			return false
		}
		field.Options = make([]QuestionOption, len(options))
		seen := make(map[string]bool, len(options))
		for i, row := range options {
			option := &field.Options[i]
			if !row.text("value", &option.Value, conversationLabelLimit) || seen[option.Value] ||
				!row.text("label", &option.Label, conversationLabelLimit) {
				return false
			}
			seen[option.Value] = true
		}
		return true
	}
	return false
}
