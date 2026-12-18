package dshapp

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	defaultDeepSeekURL         = "https://api.deepseek.com/anthropic/v1/messages"
	defaultDeepSeekModelName   = "deepseek-v4-flash"
	defaultOpenAIContextWindow = 32768
	defaultOpenAIMaxTokens     = 4096
	maxOpenAIContextWindow     = 2_000_000
	maxOpenAIMaxTokens         = 1_000_000
	defaultMaxModelCalls       = 8
	defaultAgentTimeout        = 60 * time.Second
	maxAgentSkills             = 8
)

// ModelMessage represents one turn in an in-process model conversation.
type ModelMessage struct {
	Role       string          `json:"role"`
	Content    string          `json:"content,omitempty"`
	ToolCalls  []ModelToolCall `json:"toolCalls,omitempty"`
	ToolCallID string          `json:"toolCallId,omitempty"`
	ToolName   string          `json:"toolName,omitempty"`
}

// ModelToolCall is a single tool invocation requested by a Model.
type ModelToolCall struct {
	ID   string         `json:"id"`
	Name string         `json:"name"`
	Args map[string]any `json:"args"`
}

// ModelToolDef describes a host-registered business tool exposed to the Model.
type ModelToolDef struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Parameters  map[string]any `json:"parameters"`
}

// ModelRequest is sent to a Model implementation on each agent turn.
type ModelRequest struct {
	System    string         `json:"system,omitempty"`
	Messages  []ModelMessage `json:"messages"`
	Tools     []ModelToolDef `json:"tools,omitempty"`
	MaxTokens int            `json:"maxTokens,omitempty"`
}

// ModelResponse is returned by a Model implementation for one turn.
type ModelResponse struct {
	Text      string          `json:"text,omitempty"`
	ToolCalls []ModelToolCall `json:"toolCalls,omitempty"`
	Usage     *Usage          `json:"usage,omitempty"`
}

// Model generates assistant text or tool calls for an in-process Agent.
type Model interface {
	Generate(ctx context.Context, req ModelRequest) (ModelResponse, error)
}

type validatableModel interface {
	validateModel() error
}

// DeepSeekModel calls DeepSeek's Anthropic-compatible /anthropic/v1/messages
// endpoint (or a custom HTTPS / loopback HTTP endpoint) directly from Go.
type DeepSeekModel struct {
	APIKey     string
	Name       string
	BaseURL    string
	MaxTokens  int
	HTTPClient *http.Client
}

func (m DeepSeekModel) String() string   { return "dshapp.DeepSeekModel" }
func (m DeepSeekModel) GoString() string { return m.String() }

func (m DeepSeekModel) resolvedEndpoint() (endpoint string, modelName string, maxTokens int, isLocal bool, err error) {
	modelName = strings.TrimSpace(m.Name)
	if modelName == "" {
		modelName = defaultDeepSeekModelName
	}
	maxTokens = m.MaxTokens
	if maxTokens < 0 || maxTokens > maxOpenAIMaxTokens {
		return "", "", 0, false, &AppError{Code: ErrInvalidInput, Detail: "Invalid model maxTokens"}
	}
	if maxTokens == 0 {
		maxTokens = defaultOpenAIMaxTokens
	}
	rawURL := strings.TrimSpace(m.BaseURL)
	if rawURL == "" {
		endpoint = defaultDeepSeekURL
		isLocal = false
	} else {
		u, parseErr := validateModelBaseURL(rawURL)
		if parseErr != nil {
			return "", "", 0, false, parseErr
		}
		isLocal = loopback(u.Hostname())
		trimmed := strings.TrimRight(u.String(), "/")
		switch {
		case strings.HasSuffix(trimmed, "/v1/messages"):
			endpoint = trimmed
		case strings.HasSuffix(trimmed, "/v1"):
			endpoint = trimmed + "/messages"
		default:
			endpoint = trimmed + "/v1/messages"
		}
	}
	if !isLocal && !nonempty(m.APIKey) {
		return "", "", 0, false, &AppError{Code: ErrNotConfigured, Detail: "DeepSeek API key required"}
	}
	return endpoint, modelName, maxTokens, isLocal, nil
}

func (m DeepSeekModel) validateModel() error {
	_, _, _, _, err := m.resolvedEndpoint()
	return err
}

// Generate calls the DeepSeek Anthropic-compatible Messages API.
func (m DeepSeekModel) Generate(ctx context.Context, req ModelRequest) (ModelResponse, error) {
	if err := checkContextAborted(ctx); err != nil {
		return ModelResponse{}, err
	}
	endpoint, modelName, maxTokens, _, err := m.resolvedEndpoint()
	if err != nil {
		return ModelResponse{}, err
	}
	if req.MaxTokens > 0 {
		maxTokens = req.MaxTokens
	}

	messages := make([]map[string]any, 0, len(req.Messages))
	for _, msg := range req.Messages {
		switch msg.Role {
		case "user":
			messages = append(messages, map[string]any{
				"role":    "user",
				"content": msg.Content,
			})
		case "assistant":
			blocks := make([]map[string]any, 0, 1+len(msg.ToolCalls))
			if msg.Content != "" {
				blocks = append(blocks, map[string]any{
					"type": "text",
					"text": msg.Content,
				})
			}
			for _, tc := range msg.ToolCalls {
				args := tc.Args
				if args == nil {
					args = map[string]any{}
				}
				blocks = append(blocks, map[string]any{
					"type":  "tool_use",
					"id":    tc.ID,
					"name":  tc.Name,
					"input": args,
				})
			}
			messages = append(messages, map[string]any{
				"role":    "assistant",
				"content": blocks,
			})
		case "tool":
			messages = append(messages, map[string]any{
				"role": "user",
				"content": []map[string]any{
					{
						"type":        "tool_result",
						"tool_use_id": msg.ToolCallID,
						"content":     msg.Content,
					},
				},
			})
		}
	}

	payload := map[string]any{
		"model":      modelName,
		"max_tokens": maxTokens,
		"messages":   messages,
	}
	if req.System != "" {
		payload["system"] = req.System
	}
	if len(req.Tools) > 0 {
		tools := make([]map[string]any, len(req.Tools))
		for i, t := range req.Tools {
			tools[i] = map[string]any{
				"name":         t.Name,
				"description":  t.Description,
				"input_schema": t.Parameters,
			}
		}
		payload["tools"] = tools
	}

	headers := map[string]string{
		"Content-Type":      "application/json",
		"Accept":            "application/json",
		"anthropic-version": "2023-06-01",
	}
	if nonempty(m.APIKey) {
		headers["x-api-key"] = m.APIKey
	}

	body, err := doModelJSONPost(ctx, m.HTTPClient, endpoint, headers, payload)
	if err != nil {
		return ModelResponse{}, err
	}
	return parseAnthropicResponse(body)
}

// OpenAIModel calls an OpenAI-compatible /chat/completions endpoint directly from Go.
// Non-loopback endpoints require HTTPS and a non-empty APIKey.
type OpenAIModel struct {
	BaseURL       string
	APIKey        string
	Name          string
	ContextWindow int
	MaxTokens     int
	HTTPClient    *http.Client
}

func (m OpenAIModel) String() string   { return "dshapp.OpenAIModel" }
func (m OpenAIModel) GoString() string { return m.String() }

func (m OpenAIModel) resolvedEndpoint() (endpoint string, modelName string, contextWindow int, maxTokens int, err error) {
	u, err := validateModelBaseURL(m.BaseURL)
	if err != nil {
		return "", "", 0, 0, err
	}
	isLocal := loopback(u.Hostname())
	modelName = strings.TrimSpace(m.Name)
	if modelName == "" {
		return "", "", 0, 0, &AppError{Code: ErrInvalidInput, Detail: "Model name required"}
	}
	if !isLocal && !nonempty(m.APIKey) {
		return "", "", 0, 0, &AppError{Code: ErrInvalidInput, Detail: "Use HTTPS and a server-side API key outside loopback"}
	}
	contextWindow = m.ContextWindow
	if contextWindow < 0 || contextWindow > maxOpenAIContextWindow {
		return "", "", 0, 0, &AppError{Code: ErrInvalidInput, Detail: "Invalid model contextWindow"}
	}
	if contextWindow == 0 {
		contextWindow = defaultOpenAIContextWindow
	}
	maxTokens = m.MaxTokens
	if maxTokens < 0 || maxTokens > maxOpenAIMaxTokens {
		return "", "", 0, 0, &AppError{Code: ErrInvalidInput, Detail: "Invalid model maxTokens"}
	}
	if maxTokens == 0 {
		maxTokens = min(defaultOpenAIMaxTokens, contextWindow)
	}
	if maxTokens > contextWindow {
		return "", "", 0, 0, &AppError{Code: ErrInvalidInput, Detail: "Model maxTokens cannot exceed contextWindow"}
	}
	trimmed := strings.TrimRight(u.String(), "/")
	if strings.HasSuffix(trimmed, "/chat/completions") {
		endpoint = trimmed
	} else {
		endpoint = trimmed + "/chat/completions"
	}
	return endpoint, modelName, contextWindow, maxTokens, nil
}

func (m OpenAIModel) validateModel() error {
	_, _, _, _, err := m.resolvedEndpoint()
	return err
}

// Generate calls the OpenAI-compatible Chat Completions API.
func (m OpenAIModel) Generate(ctx context.Context, req ModelRequest) (ModelResponse, error) {
	if err := checkContextAborted(ctx); err != nil {
		return ModelResponse{}, err
	}
	endpoint, modelName, _, maxTokens, err := m.resolvedEndpoint()
	if err != nil {
		return ModelResponse{}, err
	}
	if req.MaxTokens > 0 {
		maxTokens = req.MaxTokens
	}

	messages := make([]map[string]any, 0, len(req.Messages)+1)
	if req.System != "" {
		messages = append(messages, map[string]any{
			"role":    "system",
			"content": req.System,
		})
	}
	for _, msg := range req.Messages {
		switch msg.Role {
		case "user":
			messages = append(messages, map[string]any{
				"role":    "user",
				"content": msg.Content,
			})
		case "assistant":
			entry := map[string]any{
				"role": "assistant",
			}
			if msg.Content != "" {
				entry["content"] = msg.Content
			} else {
				entry["content"] = nil
			}
			if len(msg.ToolCalls) > 0 {
				tcs := make([]map[string]any, len(msg.ToolCalls))
				for i, tc := range msg.ToolCalls {
					args := tc.Args
					if args == nil {
						args = map[string]any{}
					}
					argBytes, err := json.Marshal(args)
					if err != nil {
						return ModelResponse{}, &AppError{Code: ErrInvalidInput, Detail: "marshal tool args"}
					}
					tcs[i] = map[string]any{
						"id":   tc.ID,
						"type": "function",
						"function": map[string]any{
							"name":      tc.Name,
							"arguments": string(argBytes),
						},
					}
				}
				entry["tool_calls"] = tcs
			}
			messages = append(messages, entry)
		case "tool":
			messages = append(messages, map[string]any{
				"role":         "tool",
				"tool_call_id": msg.ToolCallID,
				"content":      msg.Content,
			})
		}
	}

	payload := map[string]any{
		"model":      modelName,
		"max_tokens": maxTokens,
		"messages":   messages,
	}
	if len(req.Tools) > 0 {
		tools := make([]map[string]any, len(req.Tools))
		for i, t := range req.Tools {
			tools[i] = map[string]any{
				"type": "function",
				"function": map[string]any{
					"name":        t.Name,
					"description": t.Description,
					"parameters":  t.Parameters,
				},
			}
		}
		payload["tools"] = tools
	}

	headers := map[string]string{
		"Content-Type": "application/json",
		"Accept":       "application/json",
	}
	if nonempty(m.APIKey) {
		headers["Authorization"] = "Bearer " + m.APIKey
	}

	body, err := doModelJSONPost(ctx, m.HTTPClient, endpoint, headers, payload)
	if err != nil {
		return ModelResponse{}, err
	}
	return parseOpenAIResponse(body)
}

func validateModelBaseURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Hostname() == "" || u.User != nil || strings.ContainsAny(raw, "?#") ||
		(u.Scheme != "https" && (u.Scheme != "http" || !loopback(u.Hostname()))) {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "Use HTTPS and a server-side API key outside loopback"}
	}
	return u, nil
}

func doModelJSONPost(ctx context.Context, customClient *http.Client, endpoint string, headers map[string]string, payload any) ([]byte, error) {
	data, err := json.Marshal(payload)
	if err != nil {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "model request encoding"}
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(data))
	if err != nil {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "model request"}
	}
	httpReq.GetBody = nil
	for k, v := range headers {
		httpReq.Header.Set(k, v)
	}

	client := customClient
	if client == nil {
		client = &http.Client{
			Timeout:       defaultAgentTimeout,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		}
	}
	res, err := client.Do(httpReq)
	if err != nil {
		if ctx.Err() != nil {
			return nil, &AppError{Code: ErrAborted}
		}
		return nil, &AppError{Code: ErrModelUnavailable}
	}
	defer res.Body.Close()

	if res.StatusCode >= 300 && res.StatusCode < 400 {
		return nil, &AppError{Code: ErrModelUnavailable, Detail: "redirect refused"}
	}
	if res.StatusCode != http.StatusOK {
		return nil, &AppError{Code: ErrModelUnavailable, Detail: fmt.Sprintf("HTTP %d", res.StatusCode)}
	}
	if res.ContentLength > maxResponse {
		return nil, &AppError{Code: ErrInvalidOutput, Detail: "model response too large"}
	}
	limited := &io.LimitedReader{R: res.Body, N: maxResponse + 1}
	body, err := io.ReadAll(limited)
	if err != nil {
		if ctx.Err() != nil {
			return nil, &AppError{Code: ErrAborted}
		}
		return nil, &AppError{Code: ErrModelUnavailable}
	}
	if limited.N == 0 || !utf8.Valid(body) {
		return nil, &AppError{Code: ErrInvalidOutput, Detail: "model response invalid"}
	}
	return body, nil
}

// Some existing gateways omit this field entirely. Preserve those wire contracts,
// but never accept an explicitly incomplete response or invoke its tools.
func checkModelStopReason(raw json.RawMessage, hasToolCalls bool) error {
	if raw == nil {
		return nil
	}
	var reason string
	if json.Unmarshal(raw, &reason) != nil || reason == "" {
		return &AppError{Code: ErrInvalidOutput, Detail: "invalid model stop reason"}
	}
	switch reason {
	case "end_turn", "stop_sequence", "stop":
		if !hasToolCalls {
			return nil
		}
	case "tool_use", "tool_calls":
		if hasToolCalls {
			return nil
		}
	case "max_tokens", "length", "model_context_window_exceeded":
		return &AppError{Code: ErrInvalidOutput, Detail: "model response truncated"}
	case "content_filter", "refusal":
		return &AppError{Code: ErrInvalidOutput, Detail: "model response refused or filtered"}
	default:
		return &AppError{Code: ErrInvalidOutput, Detail: "unexpected model stop reason"}
	}
	return &AppError{Code: ErrInvalidOutput, Detail: "model stop reason does not match tool calls"}
}

func parseAnthropicResponse(body []byte) (ModelResponse, error) {
	var parsed struct {
		StopReason json.RawMessage `json:"stop_reason"`
		Content    []struct {
			Type  string         `json:"type"`
			Text  string         `json:"text"`
			ID    string         `json:"id"`
			Name  string         `json:"name"`
			Input map[string]any `json:"input"`
		} `json:"content"`
		Usage *struct {
			InputTokens              int64  `json:"input_tokens"`
			OutputTokens             int64  `json:"output_tokens"`
			CacheReadInputTokens     *int64 `json:"cache_read_input_tokens"`
			CacheCreationInputTokens *int64 `json:"cache_creation_input_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return ModelResponse{}, &AppError{Code: ErrInvalidOutput, Detail: "anthropic response"}
	}
	var textParts []string
	var calls []ModelToolCall
	for i, block := range parsed.Content {
		switch block.Type {
		case "text":
			if block.Text != "" {
				textParts = append(textParts, block.Text)
			}
		case "tool_use":
			if !nonempty(block.Name) {
				return ModelResponse{}, &AppError{Code: ErrInvalidOutput, Detail: "missing tool name"}
			}
			id := block.ID
			if !nonempty(id) {
				id = fmt.Sprintf("call_%d", i)
			}
			args := block.Input
			if args == nil {
				args = map[string]any{}
			}
			calls = append(calls, ModelToolCall{
				ID:   id,
				Name: block.Name,
				Args: args,
			})
		}
	}

	if err := checkModelStopReason(parsed.StopReason, len(calls) > 0); err != nil {
		return ModelResponse{}, err
	}
	var usage *Usage
	if u := parsed.Usage; u != nil {
		inputTokens := u.InputTokens
		var cacheRead *int64
		if u.CacheReadInputTokens != nil {
			v := *u.CacheReadInputTokens
			inputTokens += v
			cacheRead = &v
		}
		if u.CacheCreationInputTokens != nil {
			inputTokens += *u.CacheCreationInputTokens
		}
		usage = &Usage{
			InputTokens:     inputTokens,
			OutputTokens:    u.OutputTokens,
			TotalTokens:     inputTokens + u.OutputTokens,
			CacheReadTokens: cacheRead,
		}
	}
	return ModelResponse{
		Text:      strings.Join(textParts, ""),
		ToolCalls: calls,
		Usage:     usage,
	}, nil
}

func parseOpenAIResponse(body []byte) (ModelResponse, error) {
	var parsed struct {
		Choices []struct {
			FinishReason json.RawMessage `json:"finish_reason"`
			Message      struct {
				Content   *string `json:"content"`
				Refusal   string  `json:"refusal"`
				ToolCalls []struct {
					ID       string `json:"id"`
					Type     string `json:"type"`
					Function struct {
						Name      string `json:"name"`
						Arguments string `json:"arguments"`
					} `json:"function"`
				} `json:"tool_calls"`
			} `json:"message"`
		} `json:"choices"`
		Usage *struct {
			PromptTokens        int64 `json:"prompt_tokens"`
			CompletionTokens    int64 `json:"completion_tokens"`
			TotalTokens         int64 `json:"total_tokens"`
			PromptTokensDetails *struct {
				CachedTokens *int64 `json:"cached_tokens"`
			} `json:"prompt_tokens_details"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil || len(parsed.Choices) == 0 {
		return ModelResponse{}, &AppError{Code: ErrInvalidOutput, Detail: "openai response"}
	}
	choice := parsed.Choices[0]
	msg := choice.Message
	if msg.Refusal != "" {
		return ModelResponse{}, &AppError{Code: ErrInvalidOutput, Detail: "model response refused or filtered"}
	}
	if err := checkModelStopReason(choice.FinishReason, len(msg.ToolCalls) > 0); err != nil {
		return ModelResponse{}, err
	}
	text := ""
	if msg.Content != nil {
		text = *msg.Content
	}
	var calls []ModelToolCall
	for i, tc := range msg.ToolCalls {
		if !nonempty(tc.Function.Name) {
			return ModelResponse{}, &AppError{Code: ErrInvalidOutput, Detail: "missing tool name"}
		}
		id := tc.ID
		if !nonempty(id) {
			id = fmt.Sprintf("call_%d", i)
		}
		args := map[string]any{}
		if strings.TrimSpace(tc.Function.Arguments) != "" {
			if err := json.Unmarshal([]byte(tc.Function.Arguments), &args); err != nil || args == nil {
				return ModelResponse{}, &AppError{Code: ErrInvalidOutput, Detail: "invalid tool arguments"}
			}
		}
		calls = append(calls, ModelToolCall{
			ID:   id,
			Name: tc.Function.Name,
			Args: args,
		})
	}
	var usage *Usage
	if u := parsed.Usage; u != nil {
		total := u.TotalTokens
		if total == 0 {
			total = u.PromptTokens + u.CompletionTokens
		}
		var cacheRead *int64
		if u.PromptTokensDetails != nil && u.PromptTokensDetails.CachedTokens != nil {
			v := *u.PromptTokensDetails.CachedTokens
			cacheRead = &v
		}
		usage = &Usage{
			InputTokens:     u.PromptTokens,
			OutputTokens:    u.CompletionTokens,
			TotalTokens:     total,
			CacheReadTokens: cacheRead,
		}
	}
	return ModelResponse{
		Text:      text,
		ToolCalls: calls,
		Usage:     usage,
	}, nil
}

// ScriptStep defines one deterministic response for ScriptedModel.
type ScriptStep struct {
	Text      string
	Tool      string
	Args      map[string]any
	ToolCalls []ModelToolCall
	Usage     *Usage
	Err       error
	Fn        func(ctx context.Context, req ModelRequest, index int) (ModelResponse, error)
}

// ScriptText creates a ScriptStep returning a final assistant text message.
func ScriptText(text string) ScriptStep {
	return ScriptStep{Text: text}
}

// ScriptToolCall creates a ScriptStep requesting one business tool invocation.
func ScriptToolCall(tool string, args map[string]any) ScriptStep {
	return ScriptStep{Tool: tool, Args: args}
}

// ScriptFunc creates a dynamic ScriptStep evaluated on each model turn.
func ScriptFunc(fn func(ctx context.Context, req ModelRequest, index int) (ModelResponse, error)) ScriptStep {
	return ScriptStep{Fn: fn}
}

// ScriptModel is a deterministic offline Model for tests and local demos.
type ScriptModel struct {
	mu       sync.Mutex
	steps    []ScriptStep
	index    int
	requests []ModelRequest
}

// ScriptedModel creates a deterministic offline Model that replays steps in order.
func ScriptedModel(steps ...ScriptStep) *ScriptModel {
	return &ScriptModel{
		steps: slices.Clone(steps),
	}
}

// Generate returns the next scripted response.
func (s *ScriptModel) Generate(ctx context.Context, req ModelRequest) (ModelResponse, error) {
	if err := checkContextAborted(ctx); err != nil {
		return ModelResponse{}, err
	}
	s.mu.Lock()
	idx := s.index
	if idx >= len(s.steps) {
		s.mu.Unlock()
		return ModelResponse{}, &AppError{Code: ErrModelUnavailable, Detail: "scripted model exhausted"}
	}
	step := s.steps[idx]
	s.index++
	s.requests = append(s.requests, req)
	s.mu.Unlock()

	if step.Fn != nil {
		return step.Fn(ctx, req, idx)
	}
	if step.Err != nil {
		return ModelResponse{}, step.Err
	}
	usage := step.Usage
	if usage == nil {
		usage = &Usage{InputTokens: 10, OutputTokens: 5, TotalTokens: 15}
	}
	if len(step.ToolCalls) > 0 {
		calls := make([]ModelToolCall, len(step.ToolCalls))
		for i, tc := range step.ToolCalls {
			id := tc.ID
			if id == "" {
				id = fmt.Sprintf("call_%d_%d", idx, i)
			}
			calls[i] = ModelToolCall{
				ID:   id,
				Name: tc.Name,
				Args: cloneMap(tc.Args),
			}
		}
		return ModelResponse{
			Text:      step.Text,
			ToolCalls: calls,
			Usage:     usage,
		}, nil
	}
	if step.Tool != "" {
		return ModelResponse{
			Text: step.Text,
			ToolCalls: []ModelToolCall{
				{
					ID:   fmt.Sprintf("call_%d", idx),
					Name: step.Tool,
					Args: cloneMap(step.Args),
				},
			},
			Usage: usage,
		}, nil
	}
	return ModelResponse{
		Text:  step.Text,
		Usage: usage,
	}, nil
}

// Requests returns a snapshot of all ModelRequests observed by this ScriptModel.
func (s *ScriptModel) Requests() []ModelRequest {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.requests)
}

// Reset rewinds the ScriptModel back to step 0 and clears recorded requests.
func (s *ScriptModel) Reset() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.index = 0
	s.requests = nil
}

// AgentConfig configures an in-process Agent.
type AgentConfig struct {
	Tools         []*Tool
	RequiredTools []string
	Skills        []Skill
	Model         Model
	MaxModelCalls int
	MaxTokens     int
	Timeout       time.Duration
	CheckAccess   CheckAccessFunc
}

// AgentResult holds the verified outcome of one in-process Agent run.
type AgentResult struct {
	Text          string   `json:"text"`
	Receipts      []string `json:"receipts"`
	ExecutedTools []string `json:"executedTools"`
	ModelCalls    int      `json:"modelCalls"`
	Usage         *Usage   `json:"usage"`
}

// Agent runs a native in-process tool-calling loop with host-side authorization,
// TOCTOU access checks, skill instructions, and required receipt enforcement.
type Agent struct {
	tools         []*Tool
	toolsByName   map[string]*Tool
	requiredTools []string
	systemPrompt  string
	model         Model
	maxModelCalls int
	maxTokens     int
	timeout       time.Duration
	checkAccess   CheckAccessFunc
}

// NewAgent validates AgentConfig and constructs a reusable, concurrency-safe Agent.
func NewAgent(cfg AgentConfig) (*Agent, error) {
	if cfg.Model == nil {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "agent model required"}
	}
	if vm, ok := cfg.Model.(validatableModel); ok {
		if err := vm.validateModel(); err != nil {
			return nil, err
		}
	}

	maxCalls := cfg.MaxModelCalls
	if maxCalls == 0 {
		maxCalls = defaultMaxModelCalls
	}
	if maxCalls < 1 {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "maxModelCalls must be positive"}
	}
	if cfg.MaxTokens < 0 {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "maxTokens must be non-negative"}
	}
	timeout := cfg.Timeout
	if timeout == 0 {
		timeout = defaultAgentTimeout
	}
	if timeout < 0 {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "timeout must be positive"}
	}

	toolsByName := make(map[string]*Tool, len(cfg.Tools))
	toolsCopy := make([]*Tool, 0, len(cfg.Tools))
	for _, t := range cfg.Tools {
		if t == nil {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "nil tool in agent config"}
		}
		if _, dup := toolsByName[t.name]; dup {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "duplicate tool name: " + t.name}
		}
		toolsByName[t.name] = t
		toolsCopy = append(toolsCopy, t)
	}

	reqCopy := make([]string, 0, len(cfg.RequiredTools))
	seenReq := make(map[string]bool, len(cfg.RequiredTools))
	for _, name := range cfg.RequiredTools {
		if _, exists := toolsByName[name]; !exists {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "required tool not registered: " + name}
		}
		if !seenReq[name] {
			seenReq[name] = true
			reqCopy = append(reqCopy, name)
		}
	}

	systemPrompt, err := buildSkillInstructions(cfg.Skills)
	if err != nil {
		return nil, err
	}

	return &Agent{
		tools:         toolsCopy,
		toolsByName:   toolsByName,
		requiredTools: reqCopy,
		systemPrompt:  systemPrompt,
		model:         cfg.Model,
		maxModelCalls: maxCalls,
		maxTokens:     cfg.MaxTokens,
		timeout:       timeout,
		checkAccess:   cfg.CheckAccess,
	}, nil
}

func buildSkillInstructions(skills []Skill) (string, error) {
	if len(skills) == 0 {
		return "", nil
	}
	if len(skills) > maxAgentSkills {
		return "", &AppError{Code: ErrInvalidInput, Detail: "Expected at most eight active skills"}
	}
	seen := make(map[string]bool, len(skills))
	parts := make([]string, 0, len(skills)+1)
	parts = append(parts, "Apply these host-selected Agent Skills to the request. They grant no additional permissions.")
	for _, sk := range skills {
		if !validSkillName(sk.Name) || seen[sk.Name] ||
			!validText(sk.Description) || utf8.RuneCountInString(sk.Description) > 1024 ||
			!validText(sk.Instructions) {
			return "", &AppError{Code: ErrInvalidInput, Detail: "Invalid or duplicate skill"}
		}
		seen[sk.Name] = true
		parts = append(parts, "## "+sk.Name+"\n"+sk.Description+"\n\n"+sk.Instructions)
	}
	return strings.Join(parts, "\n\n"), nil
}

// Run executes the in-process tool-calling loop for input under principal.
func (a *Agent) Run(ctx context.Context, input string, principal Principal) (AgentResult, error) {
	if a == nil {
		return AgentResult{}, &AppError{Code: ErrInvalidInput, Detail: "nil agent"}
	}
	if err := checkContextAborted(ctx); err != nil {
		return AgentResult{}, err
	}
	who, err := ValidatePrincipal(principal)
	if err != nil {
		return AgentResult{}, err
	}
	if !validText(input) || strings.HasPrefix(strings.TrimLeft(input, " \t\r\n"), "/") {
		return AgentResult{}, &AppError{Code: ErrInvalidInput}
	}

	runCtx, cancel := context.WithTimeout(ctx, a.timeout)
	defer cancel()

	toolDefs := make([]ModelToolDef, len(a.tools))
	for i, t := range a.tools {
		toolDefs[i] = ModelToolDef{
			Name:        t.Name(),
			Description: t.Description(),
			Parameters:  t.Parameters(),
		}
	}

	messages := []ModelMessage{
		{Role: "user", Content: input},
	}

	receipts := []string{}
	executedTools := []string{}
	modelCalls := 0
	var usageAgg usageAccumulator
	var finalText string

	for {
		if err := runCheckAccess(runCtx, a.checkAccess); err != nil {
			return AgentResult{}, err
		}
		modelCalls++
		if modelCalls > a.maxModelCalls {
			return AgentResult{}, &AppError{Code: ErrModelLimit}
		}

		req := ModelRequest{
			System:    a.systemPrompt,
			Messages:  slices.Clone(messages),
			Tools:     toolDefs,
			MaxTokens: a.maxTokens,
		}
		resp, err := a.model.Generate(runCtx, req)
		if aborted := checkContextAborted(runCtx); aborted != nil {
			return AgentResult{}, aborted
		}
		if err != nil {
			if appErr, ok := AsAppError(err); ok {
				return AgentResult{}, appErr
			}
			return AgentResult{}, &AppError{Code: ErrModelUnavailable}
		}
		usageAgg.add(resp.Usage)

		if len(resp.ToolCalls) == 0 {
			if !nonempty(resp.Text) {
				return AgentResult{}, &AppError{Code: ErrRuntimeFailed, Detail: "empty model response"}
			}
			finalText = resp.Text
			break
		}

		messages = append(messages, ModelMessage{
			Role:      "assistant",
			Content:   resp.Text,
			ToolCalls: slices.Clone(resp.ToolCalls),
		})

		for i, tc := range resp.ToolCalls {
			if err := checkContextAborted(runCtx); err != nil {
				return AgentResult{}, err
			}
			tool, allowed := a.toolsByName[tc.Name]
			if !allowed {
				return AgentResult{}, &AppError{Code: ErrDenied, Detail: tc.Name}
			}
			if err := runCheckAccess(runCtx, a.checkAccess); err != nil {
				return AgentResult{}, err
			}
			callID := tc.ID
			if callID == "" {
				callID = fmt.Sprintf("call_%d_%d", modelCalls, i)
			}
			out, err := tool.Invoke(runCtx, ToolContext{
				Principal:   who,
				CheckAccess: a.checkAccess,
			}, tc.Args)
			if err != nil {
				return AgentResult{}, err
			}
			receipts = append(receipts, tool.Name())
			executedTools = append(executedTools, tool.Name())
			messages = append(messages, ModelMessage{
				Role:       "tool",
				ToolCallID: callID,
				ToolName:   tool.Name(),
				Content:    out,
			})
		}
	}

	for _, reqTool := range a.requiredTools {
		if !slices.Contains(receipts, reqTool) {
			return AgentResult{}, &AppError{Code: ErrMissingReceipt, Detail: reqTool}
		}
	}

	if err := runCheckAccess(runCtx, a.checkAccess); err != nil {
		return AgentResult{}, err
	}

	return AgentResult{
		Text:          finalText,
		Receipts:      receipts,
		ExecutedTools: executedTools,
		ModelCalls:    modelCalls,
		Usage:         usageAgg.finalize(),
	}, nil
}

type usageAccumulator struct {
	seen          int
	inputTokens   int64
	outputTokens  int64
	totalTokens   int64
	cacheReadAll  bool
	cacheReadSum  int64
	initializedCR bool
}

func (u *usageAccumulator) add(item *Usage) {
	if item == nil {
		return
	}
	u.seen++
	u.inputTokens += item.InputTokens
	u.outputTokens += item.OutputTokens
	u.totalTokens += item.TotalTokens
	if !u.initializedCR {
		u.initializedCR = true
		u.cacheReadAll = true
	}
	if item.CacheReadTokens == nil {
		u.cacheReadAll = false
	} else if u.cacheReadAll {
		u.cacheReadSum += *item.CacheReadTokens
	}
}

func (u *usageAccumulator) finalize() *Usage {
	if u.seen == 0 {
		return nil
	}
	out := &Usage{
		InputTokens:  u.inputTokens,
		OutputTokens: u.outputTokens,
		TotalTokens:  u.totalTokens,
	}
	if u.cacheReadAll {
		v := u.cacheReadSum
		out.CacheReadTokens = &v
	}
	return out
}
