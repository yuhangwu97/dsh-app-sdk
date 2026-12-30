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
	Provider  string          `json:"provider,omitempty"`
	ModelName string          `json:"modelName,omitempty"`
}

// Model generates assistant text or tool calls for an in-process Agent.
type Model interface {
	Generate(ctx context.Context, req ModelRequest) (ModelResponse, error)
}

type validatableModel interface {
	validateModel() error
}

// ResponseModelList is a host-configured allowlist of exact provider model IDs.
// Use AllowedResponseModels to create one. A nil list leaves the default policy in place.
type ResponseModelList struct {
	ids []string
}

// AllowedResponseModels copies the complete list of accepted IDs. NewAgent and
// Generate reject empty lists, more than 32 entries, and malformed IDs.
func AllowedResponseModels(ids ...string) *ResponseModelList {
	return &ResponseModelList{ids: slices.Clone(ids)}
}

func (l *ResponseModelList) expected(name string, strict bool) []string {
	if l != nil {
		return l.ids
	}
	if strict {
		return []string{name}
	}
	return nil
}

// DeepSeekModel calls DeepSeek's Anthropic-compatible /anthropic/v1/messages
// endpoint (or a custom HTTPS / loopback HTTP endpoint) directly from Go.
type DeepSeekModel struct {
	APIKey     string
	Name       string
	BaseURL    string
	MaxTokens  int
	HTTPClient *http.Client
	// StrictReceipts requires the expected model ID and complete token usage on every direct call.
	StrictReceipts bool
	// ResponseModels explicitly lists the only accepted IDs, overriding the request name.
	ResponseModels *ResponseModelList
}

func (m DeepSeekModel) String() string   { return "dshapp.DeepSeekModel" }
func (m DeepSeekModel) GoString() string { return m.String() }

func (m DeepSeekModel) resolvedEndpoint() (endpoint string, modelName string, maxTokens int, isLocal bool, err error) {
	modelName = strings.TrimSpace(m.Name)
	if modelName == "" {
		modelName = defaultDeepSeekModelName
	}
	if err := validateResponseModels(modelName, m.StrictReceipts, m.ResponseModels); err != nil {
		return "", "", 0, false, err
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

func (m DeepSeekModel) buildPayload(req ModelRequest, stream bool) (string, string, int, map[string]string, map[string]any, error) {
	endpoint, modelName, maxTokens, _, err := m.resolvedEndpoint()
	if err != nil {
		return "", "", 0, nil, nil, err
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
	if stream {
		payload["stream"] = true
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
	return endpoint, modelName, maxTokens, headers, payload, nil
}

// Generate calls the DeepSeek Anthropic-compatible Messages API.
func (m DeepSeekModel) Generate(ctx context.Context, req ModelRequest) (ModelResponse, error) {
	if err := checkContextAborted(ctx); err != nil {
		return ModelResponse{}, err
	}
	endpoint, modelName, maxTokens, headers, payload, err := m.buildPayload(req, false)
	if err != nil {
		return ModelResponse{}, err
	}

	policy := receiptPolicy{m.ResponseModels.expected(modelName, m.StrictReceipts), m.StrictReceipts, maxTokens}
	body, err := doModelJSONPost(ctx, m.HTTPClient, endpoint, headers, payload)
	if err != nil {
		return ModelResponse{}, err
	}
	resp, err := parseAnthropicResponse(body, policy)
	if err != nil {
		return ModelResponse{}, err
	}
	resp.Provider = "deepseek"
	if resp.ModelName == "" {
		resp.ModelName = modelName
	}
	return resp, nil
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
	// StrictReceipts requires the expected model ID and complete token usage on every direct call.
	StrictReceipts bool
	// ResponseModels explicitly lists the only accepted IDs, overriding the request name.
	ResponseModels *ResponseModelList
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
	if err := validateResponseModels(modelName, m.StrictReceipts, m.ResponseModels); err != nil {
		return "", "", 0, 0, err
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

func (m OpenAIModel) buildPayload(req ModelRequest, stream bool) (string, string, int, map[string]string, map[string]any, error) {
	endpoint, modelName, _, maxTokens, err := m.resolvedEndpoint()
	if err != nil {
		return "", "", 0, nil, nil, err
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
						return "", "", 0, nil, nil, &AppError{Code: ErrInvalidInput, Detail: "marshal tool args"}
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
	if stream {
		payload["stream"] = true
		payload["stream_options"] = map[string]any{"include_usage": true}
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
	return endpoint, modelName, maxTokens, headers, payload, nil
}

// Generate calls the OpenAI-compatible Chat Completions API.
func (m OpenAIModel) Generate(ctx context.Context, req ModelRequest) (ModelResponse, error) {
	if err := checkContextAborted(ctx); err != nil {
		return ModelResponse{}, err
	}
	endpoint, modelName, maxTokens, headers, payload, err := m.buildPayload(req, false)
	if err != nil {
		return ModelResponse{}, err
	}

	policy := receiptPolicy{m.ResponseModels.expected(modelName, m.StrictReceipts), m.StrictReceipts, maxTokens}
	body, err := doModelJSONPost(ctx, m.HTTPClient, endpoint, headers, payload)
	if err != nil {
		return ModelResponse{}, err
	}
	resp, err := parseOpenAIResponse(body, policy)
	if err != nil {
		return ModelResponse{}, err
	}
	resp.Provider = "openai"
	if resp.ModelName == "" {
		resp.ModelName = modelName
	}
	return resp, nil
}

func validateModelBaseURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Hostname() == "" || u.User != nil || strings.ContainsAny(raw, "?#") ||
		(u.Scheme != "https" && (u.Scheme != "http" || !loopback(u.Hostname()))) {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "Use HTTPS and a server-side API key outside loopback"}
	}
	return u, nil
}

func doModelPost(ctx context.Context, customClient *http.Client, endpoint string, headers map[string]string, payload any) (*http.Response, error) {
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
	if res.StatusCode >= 300 && res.StatusCode < 400 {
		res.Body.Close()
		return nil, &AppError{Code: ErrModelUnavailable, Detail: "redirect refused"}
	}
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		return nil, &AppError{Code: ErrModelUnavailable, Detail: fmt.Sprintf("HTTP %d", res.StatusCode)}
	}
	if res.ContentLength > maxResponse {
		res.Body.Close()
		return nil, &AppError{Code: ErrInvalidOutput, Detail: "model response too large"}
	}
	return res, nil
}

func readBoundedModelBody(ctx context.Context, res *http.Response) ([]byte, error) {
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

func doModelJSONPost(ctx context.Context, customClient *http.Client, endpoint string, headers map[string]string, payload any) ([]byte, error) {
	res, err := doModelPost(ctx, customClient, endpoint, headers, payload)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	return readBoundedModelBody(ctx, res)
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

func validateResponseModels(name string, strict bool, models *ResponseModelList) error {
	if !strict && models == nil {
		return nil
	}
	validID := func(id string) bool {
		if len(id) < 1 || len(id) > 100 {
			return false
		}
		for _, c := range id {
			if c < '!' || c > '~' {
				return false
			}
		}
		return true
	}
	ids := models.expected(name, strict)
	if !validID(name) || len(ids) == 0 || len(ids) > 32 {
		return &AppError{Code: ErrInvalidInput, Detail: "invalid model ID or response model list"}
	}
	for _, id := range ids {
		if !validID(id) {
			return &AppError{Code: ErrInvalidInput, Detail: "invalid response model ID"}
		}
	}
	return nil
}

type receiptPolicy struct {
	models    []string
	strict    bool
	maxTokens int
}

func (p receiptPolicy) read(fields map[string]json.RawMessage, anthropic bool) (*Usage, error) {
	if p.models != nil {
		var model string
		if json.Unmarshal(fields["model"], &model) != nil || !slices.Contains(p.models, model) {
			return nil, &AppError{Code: ErrInvalidOutput, Detail: "missing or unexpected response model"}
		}
	}
	raw := fields["usage"]
	if raw == nil || string(raw) == "null" {
		if p.strict {
			return nil, &AppError{Code: ErrMissingReceipt, Detail: "missing model usage"}
		}
		return nil, nil
	}
	var counts map[string]json.RawMessage
	var usage *Usage
	if json.Unmarshal(raw, &counts) == nil {
		if anthropic {
			usage = anthropicUsage(counts)
		} else {
			usage = openAIUsage(counts, p.strict)
		}
	}
	if !validModelUsage(usage) || usage.OutputTokens > int64(p.maxTokens) {
		if p.strict {
			return nil, &AppError{Code: ErrInvalidOutput, Detail: "invalid model usage"}
		}
		// Legacy gateways can omit or zero out counts. Don't publish partial usage.
		return nil, nil
	}
	return usage, nil
}

func validModelUsage(u *Usage) bool {
	return u != nil && u.InputTokens > 0 && u.InputTokens <= maxAppCount &&
		u.OutputTokens > 0 && u.OutputTokens <= maxAppCount &&
		u.TotalTokens <= maxAppCount && u.TotalTokens == u.InputTokens+u.OutputTokens &&
		(u.CacheReadTokens == nil || (*u.CacheReadTokens >= 0 && *u.CacheReadTokens <= u.InputTokens))
}

func anthropicUsage(counts map[string]json.RawMessage) *Usage {
	var u Usage
	if !decodeAppCount(counts["input_tokens"], &u.InputTokens) ||
		!decodeAppCount(counts["output_tokens"], &u.OutputTokens) {
		return nil
	}
	// Messages reports uncached input separately. Include cache writes and reads once.
	for _, key := range []string{"cache_read_input_tokens", "cache_creation_input_tokens"} {
		raw := counts[key]
		if raw == nil || string(raw) == "null" {
			continue
		}
		var n int64
		if !decodeAppCount(raw, &n) {
			return nil
		}
		u.InputTokens += n
		if key == "cache_read_input_tokens" {
			u.CacheReadTokens = &n
		}
	}
	if raw := counts["server_tool_use"]; raw != nil {
		var tools map[string]json.RawMessage
		if json.Unmarshal(raw, &tools) != nil {
			return nil
		}
		for _, value := range tools {
			var n int64
			if !decodeAppCount(value, &n) || n != 0 {
				return nil
			}
		}
	}
	u.TotalTokens = u.InputTokens + u.OutputTokens
	return &u
}

func openAIUsage(counts map[string]json.RawMessage, strict bool) *Usage {
	var u Usage
	if !decodeAppCount(counts["prompt_tokens"], &u.InputTokens) ||
		!decodeAppCount(counts["completion_tokens"], &u.OutputTokens) {
		return nil
	}
	if total := counts["total_tokens"]; total == nil && !strict {
		u.TotalTokens = u.InputTokens + u.OutputTokens
	} else if !decodeAppCount(total, &u.TotalTokens) {
		return nil
	}
	// Chat Completions already includes cache hits in prompt_tokens.
	var details map[string]json.RawMessage
	if raw := counts["prompt_tokens_details"]; raw != nil && json.Unmarshal(raw, &details) != nil {
		return nil
	}
	if raw := details["cached_tokens"]; raw != nil && string(raw) != "null" {
		var cached int64
		if !decodeAppCount(raw, &cached) {
			return nil
		}
		u.CacheReadTokens = &cached
	}
	if raw := counts["prompt_cache_hit_tokens"]; raw != nil {
		var hits int64
		if !decodeAppCount(raw, &hits) || (u.CacheReadTokens != nil && hits != *u.CacheReadTokens) {
			return nil
		}
		u.CacheReadTokens = &hits
	}
	if raw := counts["prompt_cache_miss_tokens"]; raw != nil {
		var misses int64
		if !decodeAppCount(raw, &misses) || u.CacheReadTokens == nil || misses+*u.CacheReadTokens != u.InputTokens {
			return nil
		}
	}
	return &u
}

func parseAnthropicResponse(body []byte, policy receiptPolicy) (ModelResponse, error) {
	var fields map[string]json.RawMessage
	var content []struct {
		Type  string         `json:"type"`
		Text  string         `json:"text"`
		ID    string         `json:"id"`
		Name  string         `json:"name"`
		Input map[string]any `json:"input"`
	}
	if json.Unmarshal(body, &fields) != nil || json.Unmarshal(fields["content"], &content) != nil || content == nil {
		return ModelResponse{}, &AppError{Code: ErrInvalidOutput, Detail: "anthropic response"}
	}
	var textParts []string
	var calls []ModelToolCall
	for i, block := range content {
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

	if err := checkModelStopReason(fields["stop_reason"], len(calls) > 0); err != nil {
		return ModelResponse{}, err
	}
	usage, err := policy.read(fields, true)
	if err != nil {
		return ModelResponse{}, err
	}
	var respModel string
	_ = json.Unmarshal(fields["model"], &respModel)
	return ModelResponse{
		Text:      strings.Join(textParts, ""),
		ToolCalls: calls,
		Usage:     usage,
		ModelName: respModel,
	}, nil
}

func parseOpenAIResponse(body []byte, policy receiptPolicy) (ModelResponse, error) {
	var fields map[string]json.RawMessage
	var choices []struct {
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
	}
	if json.Unmarshal(body, &fields) != nil || json.Unmarshal(fields["choices"], &choices) != nil ||
		len(choices) == 0 || (policy.strict && len(choices) != 1) {
		return ModelResponse{}, &AppError{Code: ErrInvalidOutput, Detail: "openai response"}
	}
	choice := choices[0]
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
	usage, err := policy.read(fields, false)
	if err != nil {
		return ModelResponse{}, err
	}
	var respModel string
	_ = json.Unmarshal(fields["model"], &respModel)
	return ModelResponse{
		Text:      text,
		ToolCalls: calls,
		Usage:     usage,
		ModelName: respModel,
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
	Middlewares   []AgentMiddleware
	ApprovalStore CheckpointStore
	ApprovalScope string
}

// AgentResult holds the verified outcome of one in-process Agent run.
type AgentResult struct {
	Text            string               `json:"text"`
	Receipts        []string             `json:"receipts"`
	ExecutedTools   []string             `json:"executedTools"`
	ModelCalls      int                  `json:"modelCalls"`
	Usage           *Usage               `json:"usage"`
	Provider        string               `json:"provider,omitempty"`
	ModelName       string               `json:"modelName,omitempty"`
	Status          string               `json:"status,omitempty"`
	RunID           string               `json:"runId,omitempty"`
	PendingApproval *PendingToolApproval `json:"pendingApproval,omitempty"`
}

// Agent runs a native in-process tool-calling loop with host-side authorization,
// TOCTOU access checks, skill instructions, middlewares, HITL approvals, and
// required receipt enforcement.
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
	middlewares   []AgentMiddleware
	approvalStore CheckpointStore
	approvalScope string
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
	if err := ValidateWriteTools(toolsCopy); err != nil {
		return nil, err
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

	approvalScope := cfg.ApprovalScope
	if approvalScope == "" {
		approvalScope = defaultApprovalScope
	} else if !validDurableID(approvalScope) {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "invalid approval scope"}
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
		middlewares:   slices.Clone(cfg.Middlewares),
		approvalStore: cfg.ApprovalStore,
		approvalScope: approvalScope,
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
	return a.RunStream(ctx, input, principal, nil)
}

// RunStream executes the in-process tool-calling loop for input under principal,
// invoking onEvent synchronously for lifecycle, streaming text, tool, and interrupt events.
func (a *Agent) RunStream(ctx context.Context, input string, principal Principal, onEvent func(AgentEvent)) (AgentResult, error) {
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

	runID, err := generateRunID()
	if err != nil {
		return AgentResult{}, err
	}

	runCtx, cancel := context.WithTimeout(ctx, a.timeout)
	defer cancel()
	if RunStateFromContext(runCtx) == nil {
		runCtx = ContextWithRunState(runCtx, NewRunState())
	}

	messages := []ModelMessage{
		{Role: "user", Content: input},
	}
	var usageAgg usageAccumulator
	return a.runLoop(runCtx, runID, who, messages, []string{}, []string{}, 0, &usageAgg, time.Now(), onEvent)
}

func (a *Agent) applyFilterTools(ctx context.Context, who Principal) (map[string]*Tool, error) {
	visible := slices.Clone(a.tools)
	for _, mw := range a.middlewares {
		if mw.FilterTools == nil {
			continue
		}
		filtered, err := mw.FilterTools(ctx, who, visible)
		if err != nil {
			if ctx.Err() != nil {
				return nil, &AppError{Code: ErrAborted}
			}
			if appErr, ok := AsAppError(err); ok {
				return nil, appErr
			}
			return nil, &AppError{Code: ErrDenied}
		}
		visible = filtered
	}
	allowedMap := make(map[string]*Tool, len(visible))
	for _, t := range visible {
		if t == nil || a.toolsByName[t.name] != t {
			return nil, &AppError{Code: ErrDenied}
		}
		allowedMap[t.name] = t
	}
	return allowedMap, nil
}

func (a *Agent) orderedToolDefs(allowedMap map[string]*Tool) []ModelToolDef {
	defs := make([]ModelToolDef, 0, len(allowedMap))
	for _, t := range a.tools {
		if _, ok := allowedMap[t.name]; ok {
			defs = append(defs, ModelToolDef{
				Name:        t.Name(),
				Description: t.Description(),
				Parameters:  t.Parameters(),
			})
		}
	}
	return defs
}

func (a *Agent) invokeModelWithMiddleware(ctx context.Context, turn int, req ModelRequest, onEvent func(AgentEvent)) (ModelResponse, error) {
	base := func(c context.Context, r ModelRequest) (ModelResponse, error) {
		if onEvent != nil {
			if sm, ok := a.model.(StreamingModel); ok {
				return sm.GenerateStream(c, r, func(delta string) {
					if delta != "" {
						onEvent(AgentEvent{
							Type:  AgentEventTextDelta,
							Turn:  turn,
							Delta: delta,
						})
					}
				})
			}
		}
		return a.model.Generate(c, r)
	}
	next := base
	for i := len(a.middlewares) - 1; i >= 0; i-- {
		mw := a.middlewares[i]
		if mw.WrapModelCall != nil {
			curNext := next
			wrap := mw.WrapModelCall
			next = func(c context.Context, r ModelRequest) (ModelResponse, error) {
				return wrap(c, r, curNext)
			}
		}
	}
	return next(ctx, req)
}

func (a *Agent) invokeToolWithMiddleware(
	ctx context.Context,
	turn int,
	callID string,
	tool *Tool,
	toolCtx ToolContext,
	args map[string]any,
	onEvent func(AgentEvent),
) (string, error) {
	start := time.Now()
	if onEvent != nil {
		onEvent(AgentEvent{
			Type:     AgentEventToolStart,
			Turn:     turn,
			ToolName: tool.Name(),
		})
	}

	var innerOut string
	var innerCalled bool
	base := func(c context.Context, info ToolCallInfo) (any, error) {
		out, err := tool.Invoke(c, ToolContext{
			Principal:      info.Principal,
			CheckAccess:    toolCtx.CheckAccess,
			IdempotencyKey: toolCtx.IdempotencyKey,
		}, info.Args)
		if err != nil {
			return nil, err
		}
		innerCalled = true
		innerOut = out
		return out, nil
	}

	next := base
	for i := len(a.middlewares) - 1; i >= 0; i-- {
		mw := a.middlewares[i]
		if mw.WrapToolCall != nil {
			curNext := next
			wrap := mw.WrapToolCall
			next = func(c context.Context, info ToolCallInfo) (any, error) {
				return wrap(c, info, curNext)
			}
		}
	}

	res, err := next(ctx, ToolCallInfo{
		Turn:      turn,
		CallID:    callID,
		Tool:      tool,
		Principal: toolCtx.Principal,
		Args:      cloneMap(args),
	})
	durMs := time.Since(start).Milliseconds()
	if err != nil {
		errCode := ErrToolFailed
		if ctx.Err() != nil {
			errCode = ErrAborted
			err = &AppError{Code: ErrAborted}
		} else if appErr, ok := AsAppError(err); ok {
			errCode = appErr.Code
		} else {
			err = &AppError{Code: ErrToolFailed, Detail: tool.Name()}
		}
		if onEvent != nil {
			onEvent(AgentEvent{
				Type:       AgentEventToolError,
				Turn:       turn,
				ToolName:   tool.Name(),
				DurationMs: durMs,
				ErrorCode:  errCode,
			})
		}
		return "", err
	}

	var outStr string
	if s, ok := res.(string); ok && innerCalled && s == innerOut {
		outStr = s
	} else if s, ok := res.(string); ok && json.Valid([]byte(s)) {
		validated, verr := validateStoredToolOutput(tool, s)
		if verr != nil {
			if onEvent != nil {
				onEvent(AgentEvent{
					Type:       AgentEventToolError,
					Turn:       turn,
					ToolName:   tool.Name(),
					DurationMs: durMs,
					ErrorCode:  ErrInvalidOutput,
				})
			}
			return "", verr
		}
		outStr = validated
	} else {
		marshaled, merr := tool.validateAndMarshalOutput(res)
		if merr != nil {
			if onEvent != nil {
				onEvent(AgentEvent{
					Type:       AgentEventToolError,
					Turn:       turn,
					ToolName:   tool.Name(),
					DurationMs: durMs,
					ErrorCode:  ErrInvalidOutput,
				})
			}
			return "", merr
		}
		outStr = marshaled
	}

	if onEvent != nil {
		onEvent(AgentEvent{
			Type:       AgentEventToolFinish,
			Turn:       turn,
			ToolName:   tool.Name(),
			DurationMs: durMs,
		})
	}
	return outStr, nil
}

func (a *Agent) runLoop(
	runCtx context.Context,
	runID string,
	who Principal,
	messages []ModelMessage,
	receipts []string,
	executedTools []string,
	modelCalls int,
	usageAgg *usageAccumulator,
	runStart time.Time,
	onEvent func(AgentEvent),
) (AgentResult, error) {
	var finalText string
	var lastProvider string
	var lastModelName string

	for {
		if err := runCheckAccess(runCtx, a.checkAccess); err != nil {
			return AgentResult{}, err
		}
		modelCalls++
		if modelCalls > a.maxModelCalls {
			return AgentResult{}, &AppError{Code: ErrModelLimit}
		}

		allowedMap, err := a.applyFilterTools(runCtx, who)
		if err != nil {
			return AgentResult{}, err
		}
		toolDefs := a.orderedToolDefs(allowedMap)

		if onEvent != nil {
			onEvent(AgentEvent{
				Type: AgentEventTurnStart,
				Turn: modelCalls,
			})
		}

		req := ModelRequest{
			System:    a.systemPrompt,
			Messages:  slices.Clone(messages),
			Tools:     toolDefs,
			MaxTokens: a.maxTokens,
		}
		resp, err := a.invokeModelWithMiddleware(runCtx, modelCalls, req, onEvent)
		if aborted := checkContextAborted(runCtx); aborted != nil {
			return AgentResult{}, aborted
		}
		if err != nil {
			if appErr, ok := AsAppError(err); ok {
				return AgentResult{}, appErr
			}
			return AgentResult{}, &AppError{Code: ErrModelUnavailable}
		}
		if resp.Provider != "" {
			lastProvider = resp.Provider
		}
		if resp.ModelName != "" {
			lastModelName = resp.ModelName
		}
		if err := usageAgg.add(resp.Usage); err != nil {
			return AgentResult{}, err
		}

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
			tool, allowed := allowedMap[tc.Name]
			if !allowed {
				if onEvent != nil {
					onEvent(AgentEvent{
						Type:      AgentEventToolError,
						Turn:      modelCalls,
						ToolName:  tc.Name,
						ErrorCode: ErrDenied,
					})
				}
				return AgentResult{}, &AppError{Code: ErrDenied, Detail: tc.Name}
			}
			if err := runCheckAccess(runCtx, a.checkAccess); err != nil {
				return AgentResult{}, err
			}
			callID := tc.ID
			if callID == "" {
				callID = fmt.Sprintf("call_%d_%d", modelCalls, i)
			}

			var idemKey string
			if tool.approval != nil {
				validatedArgs, err := a.authorizeToolForApproval(runCtx, who, tool, tc.Args)
				if err != nil {
					return AgentResult{}, err
				}
				needApproval, err := isToolApprovalRequired(runCtx, who, tool, validatedArgs)
				if err != nil {
					return AgentResult{}, err
				}
				if needApproval {
					return a.suspendForApproval(
						runCtx, runID, who, modelCalls, messages,
						tool, callID, validatedArgs, resp.ToolCalls[i+1:],
						receipts, executedTools, modelCalls, usageAgg.finalize(), onEvent,
					)
				}
				idemKey, _, err = deriveApprovalKeys(who.Tenant, a.approvalScope, runID, tool.Name(), callID, tool.approval, who, validatedArgs)
				if err != nil {
					return AgentResult{}, err
				}
			}

			out, err := a.invokeToolWithMiddleware(runCtx, modelCalls, callID, tool, ToolContext{
				Principal:      who,
				CheckAccess:    a.checkAccess,
				IdempotencyKey: idemKey,
			}, tc.Args, onEvent)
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

	finalUsage := usageAgg.finalize()
	if onEvent != nil {
		onEvent(AgentEvent{
			Type:          AgentEventRunFinish,
			Turn:          modelCalls,
			DurationMs:    time.Since(runStart).Milliseconds(),
			ModelProvider: lastProvider,
			ModelName:     lastModelName,
			Usage:         finalUsage,
		})
	}

	return AgentResult{
		Text:          finalText,
		Receipts:      receipts,
		ExecutedTools: executedTools,
		ModelCalls:    modelCalls,
		Usage:         finalUsage,
		Provider:      lastProvider,
		ModelName:     lastModelName,
		Status:        "completed",
		RunID:         runID,
	}, nil
}

type usageAccumulator struct {
	total            Usage
	incomplete       bool
	cacheReadMissing bool
}

func (u *usageAccumulator) add(item *Usage) error {
	if u.incomplete || !validModelUsage(item) {
		u.incomplete = true
		return nil
	}
	if u.total.TotalTokens+item.TotalTokens > maxAppCount {
		return &AppError{Code: ErrInvalidOutput, Detail: "model usage exceeds safe integer range"}
	}
	u.total.InputTokens += item.InputTokens
	u.total.OutputTokens += item.OutputTokens
	u.total.TotalTokens += item.TotalTokens
	if item.CacheReadTokens == nil {
		u.cacheReadMissing = true
		u.total.CacheReadTokens = nil
	} else if !u.cacheReadMissing {
		if u.total.CacheReadTokens == nil {
			u.total.CacheReadTokens = new(int64)
		}
		*u.total.CacheReadTokens += *item.CacheReadTokens
	}
	return nil
}

func (u *usageAccumulator) finalize() *Usage {
	if u.incomplete || u.total.TotalTokens == 0 {
		return nil
	}
	return &u.total
}
