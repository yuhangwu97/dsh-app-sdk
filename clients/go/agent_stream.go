package dshapp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"sort"
	"strings"
	"sync"
	"unicode/utf8"
)

const maxStreamToolCalls = 128

// Standard AgentEvent type values emitted by Agent.RunStream.
const (
	AgentEventTurnStart  = "turn.start"
	AgentEventTextDelta  = "text.delta"
	AgentEventToolStart  = "tool.start"
	AgentEventToolFinish = "tool.finish"
	AgentEventToolError  = "tool.error"
	AgentEventInterrupt  = "interrupt"
	AgentEventRunFinish  = "run.finish"
)

// AgentEvent represents a live execution lifecycle event emitted by Agent.RunStream.
type AgentEvent struct {
	Type          string               `json:"type"`
	Turn          int                  `json:"turn,omitempty"`
	Delta         string               `json:"delta,omitempty"`
	ToolName      string               `json:"toolName,omitempty"`
	DurationMs    int64                `json:"durationMs,omitempty"`
	ModelProvider string               `json:"modelProvider,omitempty"`
	ModelName     string               `json:"modelName,omitempty"`
	Usage         *TokenUsage          `json:"usage,omitempty"`
	Approval      *PendingToolApproval `json:"approval,omitempty"`
	ErrorCode     string               `json:"errorCode,omitempty"`
}

// StreamingModel is an optional extension of Model supporting incremental text streaming.
type StreamingModel interface {
	Model
	GenerateStream(ctx context.Context, req ModelRequest, onDelta func(string)) (ModelResponse, error)
}

// RunState is a thread-safe per-run key-value store attached to context.Context
// so middlewares and tools can track run-local state (such as active skill ID)
// across turns without leaking across concurrent runs.
type RunState struct {
	mu     sync.RWMutex
	values map[string]any
}

type runStateContextKey struct{}

// NewRunState creates an empty thread-safe RunState.
func NewRunState() *RunState {
	return &RunState{
		values: make(map[string]any),
	}
}

// Get retrieves a run-local value by key.
func (s *RunState) Get(key string) (any, bool) {
	if s == nil {
		return nil, false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	v, ok := s.values[key]
	return v, ok
}

// Set stores a run-local value by key.
func (s *RunState) Set(key string, val any) {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.values == nil {
		s.values = make(map[string]any)
	}
	s.values[key] = val
}

// Delete removes a run-local key.
func (s *RunState) Delete(key string) {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.values, key)
}

// ContextWithRunState attaches state to ctx.
func ContextWithRunState(ctx context.Context, state *RunState) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	if state == nil {
		return ctx
	}
	return context.WithValue(ctx, runStateContextKey{}, state)
}

// RunStateFromContext returns the RunState attached to ctx, or nil if absent.
func RunStateFromContext(ctx context.Context) *RunState {
	if ctx == nil {
		return nil
	}
	st, _ := ctx.Value(runStateContextKey{}).(*RunState)
	return st
}

// GenerateStream calls OpenAI-compatible Chat Completions with SSE streaming enabled.
func (m OpenAIModel) GenerateStream(ctx context.Context, req ModelRequest, onDelta func(string)) (ModelResponse, error) {
	if err := checkContextAborted(ctx); err != nil {
		return ModelResponse{}, err
	}
	endpoint, modelName, maxTokens, headers, payload, err := m.buildPayload(req, true)
	if err != nil {
		return ModelResponse{}, err
	}
	headers["Accept"] = "text/event-stream"

	res, err := doModelPost(ctx, m.HTTPClient, endpoint, headers, payload)
	if err != nil {
		return ModelResponse{}, err
	}
	defer res.Body.Close()

	policy := receiptPolicy{m.ResponseModels.expected(modelName, m.StrictReceipts), m.StrictReceipts, maxTokens}
	contentType, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if contentType == "application/json" {
		body, err := readBoundedModelBody(ctx, res)
		if err != nil {
			return ModelResponse{}, err
		}
		parsed, err := parseOpenAIResponse(body, policy)
		if err != nil {
			return ModelResponse{}, err
		}
		parsed.Provider = "openai"
		if parsed.ModelName == "" {
			parsed.ModelName = modelName
		}
		if onDelta != nil && parsed.Text != "" {
			onDelta(parsed.Text)
		}
		return parsed, nil
	}
	if contentType != "text/event-stream" {
		return ModelResponse{}, &AppError{Code: ErrInvalidOutput, Detail: "unexpected stream content type"}
	}

	return parseOpenAISSE(ctx, res.Body, modelName, policy, onDelta)
}

// GenerateStream calls DeepSeek's Anthropic-compatible Messages API with SSE streaming enabled.
func (m DeepSeekModel) GenerateStream(ctx context.Context, req ModelRequest, onDelta func(string)) (ModelResponse, error) {
	if err := checkContextAborted(ctx); err != nil {
		return ModelResponse{}, err
	}
	endpoint, modelName, maxTokens, headers, payload, err := m.buildPayload(req, true)
	if err != nil {
		return ModelResponse{}, err
	}
	headers["Accept"] = "text/event-stream"

	res, err := doModelPost(ctx, m.HTTPClient, endpoint, headers, payload)
	if err != nil {
		return ModelResponse{}, err
	}
	defer res.Body.Close()

	policy := receiptPolicy{m.ResponseModels.expected(modelName, m.StrictReceipts), m.StrictReceipts, maxTokens}
	contentType, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if contentType == "application/json" {
		body, err := readBoundedModelBody(ctx, res)
		if err != nil {
			return ModelResponse{}, err
		}
		parsed, err := parseAnthropicResponse(body, policy)
		if err != nil {
			return ModelResponse{}, err
		}
		parsed.Provider = "deepseek"
		if parsed.ModelName == "" {
			parsed.ModelName = modelName
		}
		if onDelta != nil && parsed.Text != "" {
			onDelta(parsed.Text)
		}
		return parsed, nil
	}
	if contentType != "text/event-stream" {
		return ModelResponse{}, &AppError{Code: ErrInvalidOutput, Detail: "unexpected stream content type"}
	}

	return parseAnthropicSSE(ctx, res.Body, modelName, policy, onDelta)
}

type sseFrame struct {
	event string
	data  string
}

func scanSSEStream(ctx context.Context, body io.Reader, handle func(sseFrame) (stop bool, err error)) error {
	limited := &io.LimitedReader{R: body, N: maxResponse + 1}
	scanner := bufio.NewScanner(limited)
	scanner.Buffer(make([]byte, 4096), maxResponse+1)
	scanner.Split(func(data []byte, eof bool) (int, []byte, error) {
		if end := bytes.IndexAny(data, "\r\n"); end >= 0 {
			n := end + 1
			if data[end] == '\r' && n < len(data) && data[n] == '\n' {
				n++
			}
			return n, data[:end], nil
		}
		if eof && len(data) > 0 {
			return len(data), data, nil
		}
		return 0, nil, nil
	})

	first := true
	curEvent := ""
	var curData strings.Builder

	flush := func() (bool, error) {
		if curEvent == "" && curData.Len() == 0 {
			return false, nil
		}
		frame := sseFrame{
			event: curEvent,
			data:  strings.TrimSuffix(curData.String(), "\n"),
		}
		curEvent = ""
		curData.Reset()
		return handle(frame)
	}

	for scanner.Scan() {
		if err := ctx.Err(); err != nil {
			return &AppError{Code: ErrAborted}
		}
		if limited.N <= 0 {
			return &AppError{Code: ErrInvalidOutput, Detail: "model stream too large"}
		}
		line := scanner.Text()
		if first {
			line = strings.TrimPrefix(line, "\uFEFF")
			first = false
		}
		if !utf8.ValidString(line) {
			return &AppError{Code: ErrInvalidOutput, Detail: "invalid UTF-8 in stream"}
		}
		if strings.HasPrefix(line, ":") {
			continue
		}
		if line == "" {
			stop, err := flush()
			if err != nil {
				return err
			}
			if stop {
				return nil
			}
			continue
		}
		field, value, _ := strings.Cut(line, ":")
		value = strings.TrimPrefix(value, " ")
		switch field {
		case "event":
			curEvent = value
		case "data":
			curData.WriteString(value)
			curData.WriteByte('\n')
		}
	}

	if limited.N <= 0 {
		return &AppError{Code: ErrInvalidOutput, Detail: "model stream too large"}
	}
	if err := scanner.Err(); err != nil {
		if ctx.Err() != nil {
			return &AppError{Code: ErrAborted}
		}
		return &AppError{Code: ErrModelUnavailable}
	}
	if _, err := flush(); err != nil {
		return err
	}
	return nil
}

func parseOpenAISSE(ctx context.Context, body io.Reader, defaultModel string, policy receiptPolicy, onDelta func(string)) (ModelResponse, error) {
	type toolAcc struct {
		id   string
		name string
		args strings.Builder
	}
	var textBuf strings.Builder
	toolMap := make(map[int]*toolAcc)
	var respModel string
	var finishReason json.RawMessage
	var usageRaw json.RawMessage
	sawChunk := false
	sawDone := false

	err := scanSSEStream(ctx, body, func(frame sseFrame) (bool, error) {
		if frame.data == "" {
			return false, nil
		}
		if strings.TrimSpace(frame.data) == "[DONE]" {
			sawDone = true
			return true, nil
		}
		var fields map[string]json.RawMessage
		if err := json.Unmarshal([]byte(frame.data), &fields); err != nil || fields == nil {
			return false, &AppError{Code: ErrInvalidOutput, Detail: "invalid openai stream chunk"}
		}
		sawChunk = true
		if rawModel, ok := fields["model"]; ok && string(rawModel) != "null" {
			var m string
			if json.Unmarshal(rawModel, &m) == nil && m != "" {
				respModel = m
			}
		}
		if rawUsage, ok := fields["usage"]; ok && len(rawUsage) > 0 && string(rawUsage) != "null" {
			usageRaw = slicesCloneRaw(rawUsage)
		}
		if rawChoices, ok := fields["choices"]; ok && string(rawChoices) != "null" {
			var choices []struct {
				FinishReason json.RawMessage `json:"finish_reason"`
				Delta        struct {
					Content   *string `json:"content"`
					Refusal   string  `json:"refusal"`
					ToolCalls []struct {
						Index    *int   `json:"index"`
						ID       string `json:"id"`
						Type     string `json:"type"`
						Function struct {
							Name      string `json:"name"`
							Arguments string `json:"arguments"`
						} `json:"function"`
					} `json:"tool_calls"`
				} `json:"delta"`
			}
			if err := json.Unmarshal(rawChoices, &choices); err != nil {
				return false, &AppError{Code: ErrInvalidOutput, Detail: "invalid openai stream choices"}
			}
			if len(choices) > 0 {
				ch := choices[0]
				if ch.Delta.Refusal != "" {
					return false, &AppError{Code: ErrInvalidOutput, Detail: "model response refused or filtered"}
				}
				if len(ch.FinishReason) > 0 && string(ch.FinishReason) != "null" {
					finishReason = slicesCloneRaw(ch.FinishReason)
				}
				if ch.Delta.Content != nil && *ch.Delta.Content != "" {
					textBuf.WriteString(*ch.Delta.Content)
					if onDelta != nil {
						onDelta(*ch.Delta.Content)
					}
				}
				for i, tc := range ch.Delta.ToolCalls {
					idx := i
					if tc.Index != nil {
						idx = *tc.Index
					}
					if idx < 0 || idx >= maxStreamToolCalls {
						return false, &AppError{Code: ErrInvalidOutput, Detail: "invalid tool call index"}
					}
					acc, exists := toolMap[idx]
					if !exists {
						acc = &toolAcc{}
						toolMap[idx] = acc
					}
					if tc.ID != "" && acc.id == "" {
						acc.id = tc.ID
					}
					if tc.Function.Name != "" && acc.name == "" {
						acc.name = tc.Function.Name
					}
					if tc.Function.Arguments != "" {
						acc.args.WriteString(tc.Function.Arguments)
					}
				}
			}
		}
		return false, nil
	})
	if err != nil {
		return ModelResponse{}, err
	}
	if !sawChunk && !sawDone {
		return ModelResponse{}, &AppError{Code: ErrInvalidOutput, Detail: "empty openai stream"}
	}

	indices := make([]int, 0, len(toolMap))
	for idx := range toolMap {
		indices = append(indices, idx)
	}
	sort.Ints(indices)

	calls := make([]ModelToolCall, 0, len(indices))
	for i, idx := range indices {
		acc := toolMap[idx]
		if !nonempty(acc.name) {
			return ModelResponse{}, &AppError{Code: ErrInvalidOutput, Detail: "missing tool name"}
		}
		id := acc.id
		if !nonempty(id) {
			id = fmt.Sprintf("call_%d", i)
		}
		args := map[string]any{}
		if rawArgs := strings.TrimSpace(acc.args.String()); rawArgs != "" {
			if err := json.Unmarshal([]byte(rawArgs), &args); err != nil || args == nil {
				return ModelResponse{}, &AppError{Code: ErrInvalidOutput, Detail: "invalid tool arguments"}
			}
		}
		calls = append(calls, ModelToolCall{
			ID:   id,
			Name: acc.name,
			Args: args,
		})
	}

	if err := checkModelStopReason(finishReason, len(calls) > 0); err != nil {
		return ModelResponse{}, err
	}

	policyFields := map[string]json.RawMessage{}
	if respModel != "" {
		b, _ := json.Marshal(respModel)
		policyFields["model"] = b
	}
	if len(usageRaw) > 0 {
		policyFields["usage"] = usageRaw
	}
	usage, err := policy.read(policyFields, false)
	if err != nil {
		return ModelResponse{}, err
	}

	if respModel == "" {
		respModel = defaultModel
	}
	return ModelResponse{
		Text:      textBuf.String(),
		ToolCalls: calls,
		Usage:     usage,
		Provider:  "openai",
		ModelName: respModel,
	}, nil
}

func parseAnthropicSSE(ctx context.Context, body io.Reader, defaultModel string, policy receiptPolicy, onDelta func(string)) (ModelResponse, error) {
	type blockAcc struct {
		typ         string
		id          string
		name        string
		input       map[string]any
		partialJSON strings.Builder
	}
	var textBuf strings.Builder
	blocks := make(map[int]*blockAcc)
	var respModel string
	var stopReason json.RawMessage
	mergedUsage := make(map[string]json.RawMessage)
	sawEvent := false

	mergeUsage := func(raw json.RawMessage) {
		if len(raw) == 0 || string(raw) == "null" {
			return
		}
		var m map[string]json.RawMessage
		if json.Unmarshal(raw, &m) == nil {
			for k, v := range m {
				mergedUsage[k] = slicesCloneRaw(v)
			}
		}
	}

	err := scanSSEStream(ctx, body, func(frame sseFrame) (bool, error) {
		if frame.data == "" {
			return false, nil
		}
		var ev struct {
			Type    string `json:"type"`
			Index   int    `json:"index"`
			Message struct {
				Model string          `json:"model"`
				Usage json.RawMessage `json:"usage"`
			} `json:"message"`
			ContentBlock struct {
				Type  string         `json:"type"`
				Text  string         `json:"text"`
				ID    string         `json:"id"`
				Name  string         `json:"name"`
				Input map[string]any `json:"input"`
			} `json:"content_block"`
			Delta struct {
				Type        string          `json:"type"`
				Text        string          `json:"text"`
				PartialJSON string          `json:"partial_json"`
				StopReason  json.RawMessage `json:"stop_reason"`
			} `json:"delta"`
			Usage json.RawMessage `json:"usage"`
		}
		if err := json.Unmarshal([]byte(frame.data), &ev); err != nil {
			return false, &AppError{Code: ErrInvalidOutput, Detail: "invalid anthropic stream chunk"}
		}
		evType := ev.Type
		if evType == "" {
			evType = frame.event
		}
		if evType == "" {
			return false, nil
		}
		sawEvent = true
		switch evType {
		case "ping":
			return false, nil
		case "error":
			return false, &AppError{Code: ErrModelUnavailable, Detail: "anthropic stream error"}
		case "message_start":
			if ev.Message.Model != "" {
				respModel = ev.Message.Model
			}
			mergeUsage(ev.Message.Usage)
		case "content_block_start":
			if ev.Index < 0 || ev.Index >= maxStreamToolCalls {
				return false, &AppError{Code: ErrInvalidOutput, Detail: "invalid content block index"}
			}
			b := &blockAcc{
				typ:   ev.ContentBlock.Type,
				id:    ev.ContentBlock.ID,
				name:  ev.ContentBlock.Name,
				input: ev.ContentBlock.Input,
			}
			blocks[ev.Index] = b
			if b.typ == "text" && ev.ContentBlock.Text != "" {
				textBuf.WriteString(ev.ContentBlock.Text)
				if onDelta != nil {
					onDelta(ev.ContentBlock.Text)
				}
			}
		case "content_block_delta":
			if ev.Index < 0 || ev.Index >= maxStreamToolCalls {
				return false, &AppError{Code: ErrInvalidOutput, Detail: "invalid content block index"}
			}
			switch ev.Delta.Type {
			case "text_delta":
				if ev.Delta.Text != "" {
					textBuf.WriteString(ev.Delta.Text)
					if onDelta != nil {
						onDelta(ev.Delta.Text)
					}
				}
			case "input_json_delta":
				b := blocks[ev.Index]
				if b == nil {
					b = &blockAcc{typ: "tool_use"}
					blocks[ev.Index] = b
				}
				b.partialJSON.WriteString(ev.Delta.PartialJSON)
			}
		case "message_delta":
			if len(ev.Delta.StopReason) > 0 && string(ev.Delta.StopReason) != "null" {
				stopReason = slicesCloneRaw(ev.Delta.StopReason)
			}
			mergeUsage(ev.Usage)
		case "message_stop":
			return true, nil
		}
		return false, nil
	})
	if err != nil {
		return ModelResponse{}, err
	}
	if !sawEvent {
		return ModelResponse{}, &AppError{Code: ErrInvalidOutput, Detail: "empty anthropic stream"}
	}

	indices := make([]int, 0, len(blocks))
	for idx := range blocks {
		indices = append(indices, idx)
	}
	sort.Ints(indices)

	var calls []ModelToolCall
	for i, idx := range indices {
		b := blocks[idx]
		if b.typ != "tool_use" {
			continue
		}
		if !nonempty(b.name) {
			return ModelResponse{}, &AppError{Code: ErrInvalidOutput, Detail: "missing tool name"}
		}
		id := b.id
		if !nonempty(id) {
			id = fmt.Sprintf("call_%d", i)
		}
		args := map[string]any{}
		if rawArgs := strings.TrimSpace(b.partialJSON.String()); rawArgs != "" {
			if err := json.Unmarshal([]byte(rawArgs), &args); err != nil || args == nil {
				return ModelResponse{}, &AppError{Code: ErrInvalidOutput, Detail: "invalid tool arguments"}
			}
		} else if b.input != nil {
			args = b.input
		}
		calls = append(calls, ModelToolCall{
			ID:   id,
			Name: b.name,
			Args: args,
		})
	}

	if err := checkModelStopReason(stopReason, len(calls) > 0); err != nil {
		return ModelResponse{}, err
	}

	policyFields := map[string]json.RawMessage{}
	if respModel != "" {
		b, _ := json.Marshal(respModel)
		policyFields["model"] = b
	}
	if len(mergedUsage) > 0 {
		uBytes, _ := json.Marshal(mergedUsage)
		policyFields["usage"] = uBytes
	}
	usage, err := policy.read(policyFields, true)
	if err != nil {
		return ModelResponse{}, err
	}

	if respModel == "" {
		respModel = defaultModel
	}
	return ModelResponse{
		Text:      textBuf.String(),
		ToolCalls: calls,
		Usage:     usage,
		Provider:  "deepseek",
		ModelName: respModel,
	}, nil
}

func slicesCloneRaw(raw json.RawMessage) json.RawMessage {
	cp := make([]byte, len(raw))
	copy(cp, raw)
	return json.RawMessage(cp)
}
