package dshapp

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const maxBridgeInvokeBody = 64_000

// DSHBridgeConfig configures the ephemeral loopback HTTP bridge for isolating a
// local DSH plugin subprocess while keeping tools, authorization, and real model
// credentials strictly inside the Go host process.
type DSHBridgeConfig struct {
	Tools         []*Tool
	RequiredTools []string
	// AllowedTools lists optional additional DSH plugin tool names expected in
	// model requests besides the host-owned business Tools.
	AllowedTools  []string
	Model         Model
	MaxModelCalls int
	MaxTokens     int
	Timeout       time.Duration
	CheckAccess   CheckAccessFunc
}

// DSHBridge is a running ephemeral 127.0.0.1:0 loopback HTTP server bridging a
// single principal's local DSH subprocess back into Go in-process tools and a
// credential-hiding model proxy.
type DSHBridge struct {
	principal     Principal
	url           string
	toolToken     string
	modelToken    string
	tools         []*Tool
	toolsByName   map[string]*Tool
	allowedTools  map[string]bool
	requiredTools []string
	model         Model
	maxModelCalls int
	maxTokens     int
	checkAccess   CheckAccessFunc

	listener net.Listener
	server   *http.Server
	ctx      context.Context
	cancel   context.CancelFunc

	mu         sync.Mutex
	receipts   []string
	modelCalls int
	failure    error
	closed     bool
}

// StartDSHBridge starts an ephemeral loopback bridge on 127.0.0.1:0 with fresh
// per-run random Bearer/API tokens. Always defer bridge.Close().
func StartDSHBridge(ctx context.Context, cfg DSHBridgeConfig, principal Principal) (*DSHBridge, error) {
	if err := checkContextAborted(ctx); err != nil {
		return nil, err
	}
	who, err := ValidatePrincipal(principal)
	if err != nil {
		return nil, err
	}
	if cfg.Model == nil {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "bridge model required"}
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

	toolsByName := make(map[string]*Tool, len(cfg.Tools))
	allowedTools := make(map[string]bool, len(cfg.Tools)+len(cfg.AllowedTools))
	toolsCopy := make([]*Tool, 0, len(cfg.Tools))
	for _, t := range cfg.Tools {
		if t == nil {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "nil tool"}
		}
		if _, dup := toolsByName[t.name]; dup {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "duplicate tool name: " + t.name}
		}
		toolsByName[t.name] = t
		allowedTools[t.name] = true
		toolsCopy = append(toolsCopy, t)
	}
	for _, name := range cfg.AllowedTools {
		if !toolName.MatchString(name) {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "invalid allowed tool name"}
		}
		allowedTools[name] = true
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

	toolToken, err := randomHexToken(32)
	if err != nil {
		return nil, &AppError{Code: ErrRuntimeFailed, Detail: "token generation"}
	}
	modelToken, err := randomHexToken(32)
	if err != nil {
		return nil, &AppError{Code: ErrRuntimeFailed, Detail: "token generation"}
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, &AppError{Code: ErrRuntimeFailed, Detail: "loopback listen"}
	}

	runCtx, cancel := context.WithCancel(ctx)
	b := &DSHBridge{
		principal:     who,
		url:           "http://" + ln.Addr().String(),
		toolToken:     toolToken,
		modelToken:    modelToken,
		tools:         toolsCopy,
		toolsByName:   toolsByName,
		allowedTools:  allowedTools,
		requiredTools: reqCopy,
		model:         cfg.Model,
		maxModelCalls: maxCalls,
		maxTokens:     cfg.MaxTokens,
		checkAccess:   cfg.CheckAccess,
		listener:      ln,
		ctx:           runCtx,
		cancel:        cancel,
		receipts:      []string{},
	}

	b.server = &http.Server{
		Handler:           http.HandlerFunc(b.serveHTTP),
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		_ = b.server.Serve(ln)
	}()
	return b, nil
}

// URL returns the loopback base URL (http://127.0.0.1:<ephemeral-port>).
func (b *DSHBridge) URL() string { return b.url }

// ToolToken returns the per-run random Bearer token for POST /invoke.
func (b *DSHBridge) ToolToken() string { return b.toolToken }

// ModelToken returns the per-run random token for the model proxy routes.
func (b *DSHBridge) ModelToken() string { return b.modelToken }

// Env returns the child subprocess environment variables matching the DSH bridge
// contract. Real upstream API keys are never included.
func (b *DSHBridge) Env() []string {
	return []string{
		"APP_BRIDGE=" + b.url,
		"APP_TOKEN=" + b.toolToken,
		"DEEPSEEK_BASE_URL=" + b.url,
		"DEEPSEEK_API_KEY=" + b.modelToken,
		"APP_MODEL_TOKEN=" + b.modelToken,
	}
}

// ToolSchemas returns the tool schemas to embed in a child DSH patch file.
func (b *DSHBridge) ToolSchemas() []ModelToolDef {
	defs := make([]ModelToolDef, len(b.tools))
	for i, t := range b.tools {
		defs[i] = ModelToolDef{
			Name:        t.Name(),
			Description: t.Description(),
			Parameters:  t.Parameters(),
		}
	}
	return defs
}

// Receipts returns a snapshot of verified host-side business tool receipts.
func (b *DSHBridge) Receipts() []string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return slices.Clone(b.receipts)
}

// ModelCalls returns the number of model calls proxied through this bridge.
func (b *DSHBridge) ModelCalls() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.modelCalls
}

// Failure returns the first host-side security/tool/model failure captured on the bridge.
func (b *DSHBridge) Failure() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.failure
}

// Verify checks for captured bridge failures, enforces RequiredTools receipts,
// and executes the final CheckAccess TOCTOU hook.
func (b *DSHBridge) Verify(ctx context.Context) error {
	if err := b.Failure(); err != nil {
		return err
	}
	receipts := b.Receipts()
	for _, reqTool := range b.requiredTools {
		if !slices.Contains(receipts, reqTool) {
			return &AppError{Code: ErrMissingReceipt, Detail: reqTool}
		}
	}
	return runCheckAccess(ctx, b.checkAccess)
}

// Close shuts down the loopback server and cancels any in-flight bridge work.
func (b *DSHBridge) Close() error {
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return nil
	}
	b.closed = true
	b.mu.Unlock()
	b.cancel()
	return b.server.Close()
}

func (b *DSHBridge) recordFailure(err error) {
	if err == nil {
		return
	}
	b.mu.Lock()
	if b.failure == nil {
		if appErr, ok := AsAppError(err); ok {
			b.failure = appErr
		} else {
			b.failure = &AppError{Code: ErrToolFailed}
		}
	}
	b.mu.Unlock()
	b.cancel()
}

func (b *DSHBridge) serveHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if b.ctx.Err() != nil || b.Failure() != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	switch r.URL.Path {
	case "/invoke":
		b.handleInvoke(w, r)
	case "/v1/messages":
		b.handleAnthropicProxy(w, r)
	case "/v1/chat/completions":
		b.handleOpenAIProxy(w, r)
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

func (b *DSHBridge) handleInvoke(w http.ResponseWriter, r *http.Request) {
	if !constantTimeEqual(r.Header.Get("Authorization"), "Bearer "+b.toolToken) {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	body, err := readBoundedBody(r.Body, maxBridgeInvokeBody)
	if err != nil {
		b.recordFailure(&AppError{Code: ErrInvalidInput, Detail: "invoke body"})
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	var payload struct {
		Name string         `json:"name"`
		Args map[string]any `json:"args"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		b.recordFailure(&AppError{Code: ErrInvalidInput, Detail: "invoke payload"})
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	tool, ok := b.toolsByName[payload.Name]
	if !ok {
		b.recordFailure(&AppError{Code: ErrDenied, Detail: payload.Name})
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if err := runCheckAccess(b.ctx, b.checkAccess); err != nil {
		b.recordFailure(err)
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	out, err := tool.Invoke(b.ctx, ToolContext{
		Principal:   b.principal,
		CheckAccess: b.checkAccess,
	}, payload.Args)
	if err != nil {
		b.recordFailure(err)
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	b.mu.Lock()
	b.receipts = append(b.receipts, tool.Name())
	b.mu.Unlock()

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, out)
}

func (b *DSHBridge) checkToolInventory(names []string) error {
	seen := make(map[string]bool, len(names))
	for _, name := range names {
		if !b.allowedTools[name] || seen[name] {
			return &AppError{Code: ErrUnexpectedTool, Detail: name}
		}
		seen[name] = true
	}
	return nil
}

func (b *DSHBridge) claimModelCall() (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.modelCalls++
	if b.modelCalls > b.maxModelCalls {
		return b.modelCalls, &AppError{Code: ErrModelLimit}
	}
	return b.modelCalls, nil
}

func (b *DSHBridge) handleAnthropicProxy(w http.ResponseWriter, r *http.Request) {
	if !constantTimeEqual(r.Header.Get("x-api-key"), b.modelToken) {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	body, err := readBoundedBody(r.Body, maxResponse)
	if err != nil {
		b.recordFailure(&AppError{Code: ErrInvalidInput, Detail: "model body"})
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if err := runCheckAccess(b.ctx, b.checkAccess); err != nil {
		b.recordFailure(err)
		w.WriteHeader(http.StatusBadRequest)
		return
	}

	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		b.recordFailure(&AppError{Code: ErrInvalidInput, Detail: "model json"})
		w.WriteHeader(http.StatusBadRequest)
		return
	}

	var names []string
	if rawTools, ok := payload["tools"].([]any); ok {
		for _, item := range rawTools {
			if m, ok := item.(map[string]any); ok {
				name, _ := m["name"].(string)
				names = append(names, name)
			}
		}
	}
	if err := b.checkToolInventory(names); err != nil {
		b.recordFailure(err)
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	callNum, err := b.claimModelCall()
	if err != nil {
		b.recordFailure(err)
		w.WriteHeader(http.StatusBadRequest)
		return
	}

	if b.maxTokens > 0 {
		payload["max_tokens"] = b.maxTokens
	}

	// If backed by DeepSeekModel, forward directly to upstream while injecting the real API key inside Go.
	if ds, ok := unwrapDeepSeekModel(b.model); ok {
		endpoint, modelName, _, _, err := ds.resolvedEndpoint()
		if err != nil {
			b.recordFailure(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if reqModel, _ := payload["model"].(string); reqModel != "" && reqModel != modelName {
			b.recordFailure(&AppError{Code: ErrDenied, Detail: "model mismatch"})
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		headers := map[string]string{
			"Content-Type":      "application/json",
			"Accept":            r.Header.Get("Accept"),
			"anthropic-version": "2023-06-01",
		}
		if headers["Accept"] == "" {
			headers["Accept"] = "application/json"
		}
		if nonempty(ds.APIKey) {
			headers["x-api-key"] = ds.APIKey
		}
		if beta := r.Header.Get("anthropic-beta"); beta != "" {
			headers["anthropic-beta"] = beta
		}
		if err := proxyUpstream(b.ctx, ds.HTTPClient, endpoint, headers, payload, w); err != nil {
			b.recordFailure(err)
			w.WriteHeader(http.StatusBadRequest)
		}
		return
	}

	// Otherwise execute the in-process Model (e.g. ScriptModel) and format Anthropic JSON or SSE.
	req := decodeAnthropicPayloadToModelRequest(payload)
	resp, err := b.model.Generate(b.ctx, req)
	if err != nil {
		b.recordFailure(err)
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	wantsStream, _ := payload["stream"].(bool)
	if strings.Contains(r.Header.Get("Accept"), "text/event-stream") || wantsStream {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, formatAnthropicSSE(resp, callNum-1))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(formatAnthropicJSON(resp, callNum-1))
}

func (b *DSHBridge) handleOpenAIProxy(w http.ResponseWriter, r *http.Request) {
	if !constantTimeEqual(r.Header.Get("Authorization"), "Bearer "+b.modelToken) {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	body, err := readBoundedBody(r.Body, maxResponse)
	if err != nil {
		b.recordFailure(&AppError{Code: ErrInvalidInput, Detail: "model body"})
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if err := runCheckAccess(b.ctx, b.checkAccess); err != nil {
		b.recordFailure(err)
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		b.recordFailure(&AppError{Code: ErrInvalidInput, Detail: "model json"})
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	var names []string
	if rawTools, ok := payload["tools"].([]any); ok {
		for _, item := range rawTools {
			if m, ok := item.(map[string]any); ok {
				if fn, ok := m["function"].(map[string]any); ok {
					name, _ := fn["name"].(string)
					names = append(names, name)
				}
			}
		}
	}
	if err := b.checkToolInventory(names); err != nil {
		b.recordFailure(err)
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	callNum, err := b.claimModelCall()
	if err != nil {
		b.recordFailure(err)
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if b.maxTokens > 0 {
		payload["max_tokens"] = b.maxTokens
	}

	if oai, ok := unwrapOpenAIModel(b.model); ok {
		endpoint, modelName, _, _, err := oai.resolvedEndpoint()
		if err != nil {
			b.recordFailure(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if reqModel, _ := payload["model"].(string); reqModel != "" && reqModel != modelName {
			b.recordFailure(&AppError{Code: ErrDenied, Detail: "model mismatch"})
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		headers := map[string]string{
			"Content-Type": "application/json",
			"Accept":       r.Header.Get("Accept"),
		}
		if headers["Accept"] == "" {
			headers["Accept"] = "application/json"
		}
		if nonempty(oai.APIKey) {
			headers["Authorization"] = "Bearer " + oai.APIKey
		}
		if err := proxyUpstream(b.ctx, oai.HTTPClient, endpoint, headers, payload, w); err != nil {
			b.recordFailure(err)
			w.WriteHeader(http.StatusBadRequest)
		}
		return
	}

	req := decodeOpenAIPayloadToModelRequest(payload)
	resp, err := b.model.Generate(b.ctx, req)
	if err != nil {
		b.recordFailure(err)
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(formatOpenAIJSON(resp, callNum-1))
}

// DSHBridgeRunConfig configures a single bridged subprocess (or custom runner) execution.
type DSHBridgeRunConfig struct {
	DSHBridgeConfig
	// Command specifies the local subprocess to execute (e.g., ["node", "dsh-worker.mjs"]).
	// Ignored when Runner is provided.
	Command []string
	Dir     string
	// Env specifies additional environment variables passed to the subprocess.
	// Bridge variables (APP_BRIDGE, APP_TOKEN, DEEPSEEK_BASE_URL, DEEPSEEK_API_KEY,
	// APP_MODEL_TOKEN) are always appended last to override any conflicting keys.
	Env []string
	// Runner optionally drives the bridge directly in-process instead of spawning Command.
	Runner func(ctx context.Context, bridge *DSHBridge) (string, error)
}

// RunWithDSHBridge starts an ephemeral loopback bridge, executes the configured
// local DSH subprocess (or custom Runner), closes the bridge, verifies host-side
// security failures, required tool receipts and final CheckAccess, and returns
// an AgentResult.
func RunWithDSHBridge(ctx context.Context, cfg DSHBridgeRunConfig, principal Principal) (AgentResult, error) {
	if err := checkContextAborted(ctx); err != nil {
		return AgentResult{}, err
	}
	if cfg.Runner == nil && len(cfg.Command) == 0 {
		return AgentResult{}, &AppError{Code: ErrInvalidInput, Detail: "bridge Runner or Command required"}
	}
	timeout := cfg.Timeout
	if timeout == 0 {
		timeout = defaultAgentTimeout
	}
	if timeout < 0 {
		return AgentResult{}, &AppError{Code: ErrInvalidInput, Detail: "timeout must be positive"}
	}

	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	bridge, err := StartDSHBridge(runCtx, cfg.DSHBridgeConfig, principal)
	if err != nil {
		return AgentResult{}, err
	}
	defer bridge.Close()

	var text string
	var runErr error
	if cfg.Runner != nil {
		text, runErr = cfg.Runner(runCtx, bridge)
	} else {
		cmd := exec.CommandContext(runCtx, cfg.Command[0], cfg.Command[1:]...)
		cmd.Dir = cfg.Dir
		cmd.Env = append(slices.Clone(cfg.Env), bridge.Env()...)
		var stdout bytes.Buffer
		cmd.Stdout = &limitedWriter{w: &stdout, max: maxResponse}
		runErr = cmd.Run()
		text = strings.TrimSpace(stdout.String())
	}

	_ = bridge.Close()

	if bridgeErr := bridge.Failure(); bridgeErr != nil {
		return AgentResult{}, bridgeErr
	}
	if runCtx.Err() != nil {
		return AgentResult{}, &AppError{Code: ErrAborted}
	}
	if runErr != nil {
		if appErr, ok := AsAppError(runErr); ok {
			return AgentResult{}, appErr
		}
		return AgentResult{}, &AppError{Code: ErrRuntimeFailed}
	}
	if !nonempty(text) {
		return AgentResult{}, &AppError{Code: ErrRuntimeFailed, Detail: "empty bridge output"}
	}
	if err := bridge.Verify(runCtx); err != nil {
		return AgentResult{}, err
	}
	receipts := bridge.Receipts()
	return AgentResult{
		Text:          text,
		Receipts:      receipts,
		ExecutedTools: slices.Clone(receipts),
		ModelCalls:    bridge.ModelCalls(),
	}, nil
}

type limitedWriter struct {
	w   io.Writer
	n   int
	max int
}

func (l *limitedWriter) Write(p []byte) (int, error) {
	if l.n+len(p) > l.max {
		return 0, &AppError{Code: ErrInvalidOutput, Detail: "bridge output too large"}
	}
	n, err := l.w.Write(p)
	l.n += n
	return n, err
}

func randomHexToken(numBytes int) (string, error) {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func constantTimeEqual(a, b string) bool {
	if len(a) != len(b) || len(a) == 0 {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

func readBoundedBody(r io.Reader, max int64) ([]byte, error) {
	limited := &io.LimitedReader{R: r, N: max + 1}
	data, err := io.ReadAll(limited)
	if err != nil {
		return nil, err
	}
	if limited.N == 0 || !utf8.Valid(data) {
		return nil, &AppError{Code: ErrInvalidInput}
	}
	return data, nil
}

func unwrapDeepSeekModel(m Model) (DeepSeekModel, bool) {
	switch v := m.(type) {
	case DeepSeekModel:
		return v, true
	case *DeepSeekModel:
		if v != nil {
			return *v, true
		}
	}
	return DeepSeekModel{}, false
}

func unwrapOpenAIModel(m Model) (OpenAIModel, bool) {
	switch v := m.(type) {
	case OpenAIModel:
		return v, true
	case *OpenAIModel:
		if v != nil {
			return *v, true
		}
	}
	return OpenAIModel{}, false
}

func proxyUpstream(ctx context.Context, customClient *http.Client, endpoint string, headers map[string]string, payload any, w http.ResponseWriter) error {
	data, err := json.Marshal(payload)
	if err != nil {
		return &AppError{Code: ErrInvalidInput}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(data))
	if err != nil {
		return &AppError{Code: ErrInvalidInput}
	}
	req.GetBody = nil
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	client := customClient
	if client == nil {
		client = &http.Client{
			Timeout:       defaultAgentTimeout,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		}
	}
	res, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return &AppError{Code: ErrAborted}
		}
		return &AppError{Code: ErrModelUnavailable}
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return &AppError{Code: ErrModelUnavailable, Detail: fmt.Sprintf("HTTP %d", res.StatusCode)}
	}
	ct := res.Header.Get("Content-Type")
	if ct == "" {
		ct = "application/json"
	}
	w.Header().Set("Content-Type", ct)
	w.WriteHeader(http.StatusOK)
	_, err = io.Copy(w, io.LimitReader(res.Body, maxResponse))
	if err != nil && ctx.Err() != nil {
		return &AppError{Code: ErrAborted}
	}
	return err
}

func decodeAnthropicPayloadToModelRequest(payload map[string]any) ModelRequest {
	req := ModelRequest{}
	if sys, ok := payload["system"].(string); ok {
		req.System = sys
	}
	if rawMsgs, ok := payload["messages"].([]any); ok {
		for _, item := range rawMsgs {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			role, _ := m["role"].(string)
			content, _ := m["content"].(string)
			req.Messages = append(req.Messages, ModelMessage{Role: role, Content: content})
		}
	}
	if rawTools, ok := payload["tools"].([]any); ok {
		for _, item := range rawTools {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			name, _ := m["name"].(string)
			desc, _ := m["description"].(string)
			params, _ := m["input_schema"].(map[string]any)
			req.Tools = append(req.Tools, ModelToolDef{Name: name, Description: desc, Parameters: params})
		}
	}
	return req
}

func decodeOpenAIPayloadToModelRequest(payload map[string]any) ModelRequest {
	req := ModelRequest{}
	if rawMsgs, ok := payload["messages"].([]any); ok {
		for _, item := range rawMsgs {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			role, _ := m["role"].(string)
			content, _ := m["content"].(string)
			if role == "system" {
				req.System = content
				continue
			}
			req.Messages = append(req.Messages, ModelMessage{Role: role, Content: content})
		}
	}
	if rawTools, ok := payload["tools"].([]any); ok {
		for _, item := range rawTools {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			fn, _ := m["function"].(map[string]any)
			name, _ := fn["name"].(string)
			desc, _ := fn["description"].(string)
			params, _ := fn["parameters"].(map[string]any)
			req.Tools = append(req.Tools, ModelToolDef{Name: name, Description: desc, Parameters: params})
		}
	}
	return req
}

func formatAnthropicJSON(resp ModelResponse, index int) map[string]any {
	blocks := make([]map[string]any, 0, 1+len(resp.ToolCalls))
	if resp.Text != "" {
		blocks = append(blocks, map[string]any{"type": "text", "text": resp.Text})
	}
	for i, tc := range resp.ToolCalls {
		id := tc.ID
		if id == "" {
			id = fmt.Sprintf("call_%d_%d", index, i)
		}
		args := tc.Args
		if args == nil {
			args = map[string]any{}
		}
		blocks = append(blocks, map[string]any{
			"type":  "tool_use",
			"id":    id,
			"name":  tc.Name,
			"input": args,
		})
	}
	stopReason := "end_turn"
	if len(resp.ToolCalls) > 0 {
		stopReason = "tool_use"
	}
	inTok, outTok := int64(10), int64(5)
	if resp.Usage != nil {
		inTok = resp.Usage.InputTokens
		outTok = resp.Usage.OutputTokens
	}
	return map[string]any{
		"id":          fmt.Sprintf("msg_%d", index),
		"type":        "message",
		"role":        "assistant",
		"model":       defaultDeepSeekModelName,
		"content":     blocks,
		"stop_reason": stopReason,
		"usage": map[string]any{
			"input_tokens":  inTok,
			"output_tokens": outTok,
		},
	}
}

func formatAnthropicSSE(resp ModelResponse, index int) string {
	isCall := len(resp.ToolCalls) > 0
	var blockStart, blockDelta map[string]any
	stopReason := "end_turn"
	if isCall {
		tc := resp.ToolCalls[0]
		id := tc.ID
		if id == "" {
			id = fmt.Sprintf("call_%d", index)
		}
		args := tc.Args
		if args == nil {
			args = map[string]any{}
		}
		argJSON, _ := json.Marshal(args)
		blockStart = map[string]any{"type": "tool_use", "id": id, "name": tc.Name, "input": map[string]any{}}
		blockDelta = map[string]any{"type": "input_json_delta", "partial_json": string(argJSON)}
		stopReason = "tool_use"
	} else {
		blockStart = map[string]any{"type": "text", "text": ""}
		blockDelta = map[string]any{"type": "text_delta", "text": resp.Text}
	}
	inTok, outTok := int64(10), int64(5)
	if resp.Usage != nil {
		inTok = resp.Usage.InputTokens
		outTok = resp.Usage.OutputTokens
	}
	events := []struct {
		typ  string
		data map[string]any
	}{
		{
			typ: "message_start",
			data: map[string]any{
				"type": "message_start",
				"message": map[string]any{
					"id":      fmt.Sprintf("msg_%d", index),
					"model":   defaultDeepSeekModelName,
					"role":    "assistant",
					"type":    "message",
					"content": []any{},
					"usage":   map[string]any{"input_tokens": inTok, "output_tokens": 0},
				},
			},
		},
		{
			typ: "content_block_start",
			data: map[string]any{
				"type":          "content_block_start",
				"index":         0,
				"content_block": blockStart,
			},
		},
		{
			typ: "content_block_delta",
			data: map[string]any{
				"type":  "content_block_delta",
				"index": 0,
				"delta": blockDelta,
			},
		},
		{
			typ:  "content_block_stop",
			data: map[string]any{"type": "content_block_stop", "index": 0},
		},
		{
			typ: "message_delta",
			data: map[string]any{
				"type":  "message_delta",
				"delta": map[string]any{"stop_reason": stopReason},
				"usage": map[string]any{"output_tokens": outTok},
			},
		},
		{
			typ:  "message_stop",
			data: map[string]any{"type": "message_stop"},
		},
	}
	var sb strings.Builder
	for _, ev := range events {
		b, _ := json.Marshal(ev.data)
		sb.WriteString("event: ")
		sb.WriteString(ev.typ)
		sb.WriteString("\ndata: ")
		sb.Write(b)
		sb.WriteString("\n\n")
	}
	return sb.String()
}

func formatOpenAIJSON(resp ModelResponse, index int) map[string]any {
	msg := map[string]any{
		"role":    "assistant",
		"content": resp.Text,
	}
	finishReason := "stop"
	if len(resp.ToolCalls) > 0 {
		finishReason = "tool_calls"
		tcs := make([]map[string]any, len(resp.ToolCalls))
		for i, tc := range resp.ToolCalls {
			id := tc.ID
			if id == "" {
				id = fmt.Sprintf("call_%d_%d", index, i)
			}
			args := tc.Args
			if args == nil {
				args = map[string]any{}
			}
			argJSON, _ := json.Marshal(args)
			tcs[i] = map[string]any{
				"id":   id,
				"type": "function",
				"function": map[string]any{
					"name":      tc.Name,
					"arguments": string(argJSON),
				},
			}
		}
		msg["tool_calls"] = tcs
	}
	inTok, outTok := int64(10), int64(5)
	if resp.Usage != nil {
		inTok = resp.Usage.InputTokens
		outTok = resp.Usage.OutputTokens
	}
	return map[string]any{
		"id":     fmt.Sprintf("chatcmpl_%d", index),
		"object": "chat.completion",
		"choices": []map[string]any{
			{
				"index":         0,
				"message":       msg,
				"finish_reason": finishReason,
			},
		},
		"usage": map[string]any{
			"prompt_tokens":     inTok,
			"completion_tokens": outTok,
			"total_tokens":      inTok + outTok,
		},
	}
}
