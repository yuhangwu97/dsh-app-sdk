package dshapp

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

const (
	defaultMCPMaxCalls       = 8
	defaultMCPMaxOutputBytes = 48 * 1024
	defaultMCPCallTimeout    = 7 * time.Second
	maxMCPJSONRPCBytes       = 1_000_000
	mcpProtocolVersion       = "2024-11-05"
)

var mcpToolNamePattern = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$`)

// MCPToolDef defines one tool exposed by an InMemoryMCPServer and optionally
// bridged into an Agent via MCPServerToTools.
type MCPToolDef struct {
	Name        string
	Description string
	Parameters  map[string]any
	Output      map[string]any
	ReadOnly    bool
	Write       bool
	Approval    *ToolApproval
	Authorize   func(ctx context.Context, principal Principal, args map[string]any) (bool, error)
	Execute     func(ctx context.Context, tc ToolContext, args map[string]any) (any, error)
}

// MCPToolInfo describes a tool returned by InMemoryMCPServer.ListTools and
// JSON-RPC tools/list.
type MCPToolInfo struct {
	Name             string         `json:"name"`
	Description      string         `json:"description"`
	InputSchema      map[string]any `json:"inputSchema"`
	ReadOnly         bool           `json:"readOnly,omitempty"`
	Write            bool           `json:"write,omitempty"`
	RequiresApproval bool           `json:"requiresApproval,omitempty"`
}

// MCPContentBlock represents one content item in an MCP tools/call response.
type MCPContentBlock struct {
	Type string `json:"type"`
	Text string `json:"text,omitempty"`
}

// MCPCallResult is returned by InMemoryMCPServer.CallTool and serialized as the
// JSON-RPC result for tools/call.
type MCPCallResult struct {
	Content           []MCPContentBlock `json:"content"`
	StructuredContent any               `json:"structuredContent,omitempty"`
	IsError           bool              `json:"isError,omitempty"`
	RawJSON           string            `json:"-"`
}

// InMemoryMCPServerOptions configures an InMemoryMCPServer.
type InMemoryMCPServerOptions struct {
	Name           string
	Version        string
	Tools          []MCPToolDef
	MaxCalls       int
	MaxOutputBytes int
	CallTimeout    time.Duration
	CheckAccess    CheckAccessFunc
}

type compiledMCPTool struct {
	def      MCPToolDef
	params   *compiledSchemaNode
	output   *compiledSchemaNode
	approval *ToolApproval
}

// InMemoryMCPServer provides a zero-dependency in-process MCP server with
// schema validation, host authorization, per-request call caps, output byte
// caps, per-call timeouts, and JSON-RPC 2.0 handling for /api/mcp.
type InMemoryMCPServer struct {
	name           string
	version        string
	tools          []*compiledMCPTool
	byName         map[string]*compiledMCPTool
	maxCalls       int
	maxOutputBytes int
	callTimeout    time.Duration
	checkAccess    CheckAccessFunc
	counterKey     string
	mu             sync.Mutex
}

// NewInMemoryMCPServer validates opts and constructs a thread-safe InMemoryMCPServer.
func NewInMemoryMCPServer(opts InMemoryMCPServerOptions) (*InMemoryMCPServer, error) {
	name := opts.Name
	if name == "" {
		name = "dsh-mcp-server"
	} else if !validText(name) {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "invalid mcp server name"}
	}
	version := opts.Version
	if version == "" {
		version = "1.0.0"
	} else if !validText(version) {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "invalid mcp server version"}
	}
	maxCalls := opts.MaxCalls
	if maxCalls < 0 {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "maxCalls must be positive"}
	}
	if maxCalls == 0 {
		maxCalls = defaultMCPMaxCalls
	}
	maxOut := opts.MaxOutputBytes
	if maxOut < 0 {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "maxOutputBytes must be positive"}
	}
	if maxOut == 0 {
		maxOut = defaultMCPMaxOutputBytes
	}
	timeout := opts.CallTimeout
	if timeout < 0 {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "callTimeout must be positive"}
	}
	if timeout == 0 {
		timeout = defaultMCPCallTimeout
	}

	compiled := make([]*compiledMCPTool, 0, len(opts.Tools))
	byName := make(map[string]*compiledMCPTool, len(opts.Tools))
	for _, def := range opts.Tools {
		if !mcpToolNamePattern.MatchString(def.Name) {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "invalid mcp tool name"}
		}
		if _, dup := byName[def.Name]; dup {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "duplicate mcp tool name: " + def.Name}
		}
		if !validText(def.Description) {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "mcp tool description required"}
		}
		if def.Authorize == nil || def.Execute == nil {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "mcp tool authorize and execute required"}
		}
		if def.ReadOnly && (def.Write || (def.Approval != nil && def.Approval.Write)) {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "mcp tool cannot be both readOnly and write"}
		}

		rawParams := def.Parameters
		if len(rawParams) == 0 {
			rawParams = map[string]any{
				"type":                 "object",
				"properties":           map[string]any{},
				"additionalProperties": false,
			}
		}
		paramsNode, err := compileRootObjectSchema(rawParams)
		if err != nil {
			return nil, err
		}
		var outputNode *compiledSchemaNode
		if len(def.Output) > 0 {
			outputNode, err = compileValueNode(def.Output, "output", 0, &schemaCompileState{})
			if err != nil {
				return nil, err
			}
		}
		var approvalCopy *ToolApproval
		if def.Approval != nil {
			cp := *def.Approval
			approvalCopy = &cp
		}
		entry := &compiledMCPTool{
			def:      def,
			params:   paramsNode,
			output:   outputNode,
			approval: approvalCopy,
		}
		compiled = append(compiled, entry)
		byName[def.Name] = entry
	}

	srv := &InMemoryMCPServer{
		name:           name,
		version:        version,
		tools:          compiled,
		byName:         byName,
		maxCalls:       maxCalls,
		maxOutputBytes: maxOut,
		callTimeout:    timeout,
		checkAccess:    opts.CheckAccess,
	}
	srv.counterKey = fmt.Sprintf("mcp.calls.%p", srv)
	return srv, nil
}

// WithMCPRequestState ensures ctx carries a RunState so sequential or concurrent
// MCP calls in the same logical request share the MaxCalls budget.
func WithMCPRequestState(ctx context.Context) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	if RunStateFromContext(ctx) != nil {
		return ctx
	}
	return ContextWithRunState(ctx, NewRunState())
}

func (s *InMemoryMCPServer) consumeCallBudget(ctx context.Context) error {
	rs := RunStateFromContext(ctx)
	if rs == nil {
		return nil
	}
	s.mu.Lock()
	raw, ok := rs.Get(s.counterKey)
	var counter *atomic.Int64
	if ok {
		counter, _ = raw.(*atomic.Int64)
	}
	if counter == nil {
		counter = &atomic.Int64{}
		rs.Set(s.counterKey, counter)
	}
	s.mu.Unlock()

	if counter.Add(1) > int64(s.maxCalls) {
		return &AppError{Code: ErrToolFailed, Detail: "mcp call limit exceeded"}
	}
	return nil
}

// ListTools returns metadata and cloned JSON Schemas for all registered tools
// after validating principal and optional CheckAccess.
func (s *InMemoryMCPServer) ListTools(ctx context.Context, who Principal) ([]MCPToolInfo, error) {
	if s == nil {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "nil mcp server"}
	}
	if err := checkContextAborted(ctx); err != nil {
		return nil, err
	}
	if _, err := ValidatePrincipal(who); err != nil {
		return nil, err
	}
	if err := runCheckAccess(ctx, s.checkAccess); err != nil {
		return nil, err
	}
	out := make([]MCPToolInfo, len(s.tools))
	for i, t := range s.tools {
		out[i] = MCPToolInfo{
			Name:             t.def.Name,
			Description:      t.def.Description,
			InputSchema:      exportJSONSchema(t.params),
			ReadOnly:         t.def.ReadOnly,
			Write:            t.def.Write || (t.approval != nil && t.approval.Write),
			RequiresApproval: t.approval != nil,
		}
	}
	return out, nil
}

// CallTool validates arguments, enforces host authorization, CheckAccess,
// per-request MaxCalls, CallTimeout, and MaxOutputBytes, and returns an MCPCallResult.
func (s *InMemoryMCPServer) CallTool(ctx context.Context, who Principal, name string, args map[string]any) (MCPCallResult, error) {
	if s == nil {
		return MCPCallResult{}, &AppError{Code: ErrInvalidInput, Detail: "nil mcp server"}
	}
	if err := checkContextAborted(ctx); err != nil {
		return MCPCallResult{}, err
	}
	principal, err := ValidatePrincipal(who)
	if err != nil {
		return MCPCallResult{}, err
	}
	t := s.byName[name]
	if t == nil {
		return MCPCallResult{}, &AppError{Code: ErrUnexpectedTool, Detail: name}
	}
	if args == nil {
		args = map[string]any{}
	}
	validatedArgs, err := validateObjectArgs(args, t.params, t.def.Name)
	if err != nil {
		return MCPCallResult{}, err
	}

	allowed, err := t.def.Authorize(ctx, principal, cloneMap(validatedArgs))
	if err != nil {
		if ctx.Err() != nil {
			return MCPCallResult{}, &AppError{Code: ErrAborted}
		}
		if appErr, ok := AsAppError(err); ok && (appErr.Code == ErrDenied || appErr.Code == ErrAborted) {
			return MCPCallResult{}, &AppError{Code: appErr.Code, Detail: t.def.Name}
		}
		return MCPCallResult{}, &AppError{Code: ErrDenied, Detail: t.def.Name}
	}
	if !allowed {
		return MCPCallResult{}, &AppError{Code: ErrDenied, Detail: t.def.Name}
	}
	if err := runCheckAccess(ctx, s.checkAccess); err != nil {
		return MCPCallResult{}, err
	}

	res, err := s.executeBounded(ctx, ToolContext{
		Principal:   principal,
		CheckAccess: s.checkAccess,
	}, t, validatedArgs)
	if err != nil {
		return MCPCallResult{}, err
	}
	if err := runCheckAccess(ctx, s.checkAccess); err != nil {
		return MCPCallResult{}, err
	}
	return res, nil
}

func (s *InMemoryMCPServer) executeBounded(ctx context.Context, tc ToolContext, t *compiledMCPTool, validatedArgs map[string]any) (MCPCallResult, error) {
	if err := s.consumeCallBudget(ctx); err != nil {
		return MCPCallResult{}, err
	}

	callCtx, cancel := context.WithTimeout(ctx, s.callTimeout)
	defer cancel()

	type execOutcome struct {
		val any
		err error
	}
	done := make(chan execOutcome, 1)
	go func() {
		v, err := t.def.Execute(callCtx, ToolContext{
			Principal:      tc.Principal,
			CheckAccess:    tc.CheckAccess,
			IdempotencyKey: tc.IdempotencyKey,
		}, cloneMap(validatedArgs))
		done <- execOutcome{val: v, err: err}
	}()

	var out execOutcome
	select {
	case out = <-done:
	case <-callCtx.Done():
		if ctx.Err() != nil {
			return MCPCallResult{}, &AppError{Code: ErrAborted}
		}
		return MCPCallResult{}, &AppError{Code: ErrToolFailed, Detail: "mcp call timeout"}
	}

	if out.err != nil {
		if ctx.Err() != nil {
			return MCPCallResult{}, &AppError{Code: ErrAborted}
		}
		if callCtx.Err() != nil {
			return MCPCallResult{}, &AppError{Code: ErrToolFailed, Detail: "mcp call timeout"}
		}
		if appErr, ok := AsAppError(out.err); ok {
			return MCPCallResult{}, &AppError{Code: appErr.Code, Detail: t.def.Name}
		}
		return MCPCallResult{}, &AppError{Code: ErrToolFailed, Detail: t.def.Name}
	}

	raw, err := json.Marshal(out.val)
	if err != nil || len(raw) == 0 || len(raw) > s.maxOutputBytes || !utf8.Valid(raw) {
		return MCPCallResult{}, &AppError{Code: ErrInvalidOutput, Detail: t.def.Name}
	}

	var decoded any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		return MCPCallResult{}, &AppError{Code: ErrInvalidOutput, Detail: t.def.Name}
	}
	if t.output != nil {
		if _, err := validateValueNode(decoded, t.output, t.def.Name, ErrInvalidOutput); err != nil {
			return MCPCallResult{}, err
		}
	}

	rawStr := string(raw)
	return MCPCallResult{
		Content: []MCPContentBlock{
			{Type: "text", Text: rawStr},
		},
		StructuredContent: decoded,
		RawJSON:           rawStr,
	}, nil
}

type mcpJSONRPCRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type mcpJSONRPCError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type mcpJSONRPCResponse struct {
	JSONRPC string           `json:"jsonrpc"`
	ID      json.RawMessage  `json:"id"`
	Result  any              `json:"result,omitempty"`
	Error   *mcpJSONRPCError `json:"error,omitempty"`
}

// HandleJSONRPC processes a single JSON-RPC 2.0 request (or batch array) for
// initialize, ping, tools/list, and tools/call under principal who, making it
// suitable to back /api/mcp HTTP handlers directly.
func (s *InMemoryMCPServer) HandleJSONRPC(ctx context.Context, who Principal, rawReq []byte) ([]byte, error) {
	if s == nil {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "nil mcp server"}
	}
	if err := checkContextAborted(ctx); err != nil {
		return nil, err
	}
	principal, err := ValidatePrincipal(who)
	if err != nil {
		return nil, err
	}
	if len(rawReq) == 0 || len(rawReq) > maxMCPJSONRPCBytes || !utf8.Valid(rawReq) {
		return marshalJSONRPCError(json.RawMessage("null"), -32700, ErrInvalidInput)
	}

	reqCtx := WithMCPRequestState(ctx)

	trimmed := trimLeftSpace(rawReq)
	if len(trimmed) > 0 && trimmed[0] == '[' {
		var batch []json.RawMessage
		if err := json.Unmarshal(trimmed, &batch); err != nil || len(batch) == 0 {
			return marshalJSONRPCError(json.RawMessage("null"), -32600, ErrInvalidInput)
		}
		responses := make([]json.RawMessage, 0, len(batch))
		for _, item := range batch {
			respBytes, respErr := s.handleSingleJSONRPC(reqCtx, principal, item)
			if respErr != nil {
				return nil, respErr
			}
			if len(respBytes) > 0 {
				responses = append(responses, respBytes)
			}
		}
		if len(responses) == 0 {
			return nil, nil
		}
		return json.Marshal(responses)
	}

	return s.handleSingleJSONRPC(reqCtx, principal, trimmed)
}

func (s *InMemoryMCPServer) handleSingleJSONRPC(ctx context.Context, who Principal, rawReq []byte) ([]byte, error) {
	var req mcpJSONRPCRequest
	if err := json.Unmarshal(rawReq, &req); err != nil {
		return marshalJSONRPCError(json.RawMessage("null"), -32700, ErrInvalidInput)
	}
	id := req.ID
	hasID := len(id) > 0 && string(id) != "null"
	if req.JSONRPC != "2.0" || !validText(req.Method) {
		return marshalJSONRPCError(nullIfEmpty(id), -32600, ErrInvalidInput)
	}

	if req.Method == "notifications/initialized" && !hasID {
		return nil, nil
	}
	if !hasID {
		id = json.RawMessage("null")
	}

	switch req.Method {
	case "initialize":
		return marshalJSONRPCResult(id, map[string]any{
			"protocolVersion": mcpProtocolVersion,
			"capabilities": map[string]any{
				"tools": map[string]any{},
			},
			"serverInfo": map[string]any{
				"name":    s.name,
				"version": s.version,
			},
		})
	case "ping":
		return marshalJSONRPCResult(id, map[string]any{})
	case "tools/list":
		tools, err := s.ListTools(ctx, who)
		if err != nil {
			return marshalJSONRPCAppError(id, err)
		}
		return marshalJSONRPCResult(id, map[string]any{"tools": tools})
	case "tools/call":
		var params struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if len(req.Params) == 0 || json.Unmarshal(req.Params, &params) != nil || !validText(params.Name) {
			return marshalJSONRPCError(id, -32602, ErrInvalidInput)
		}
		res, err := s.CallTool(ctx, who, params.Name, params.Arguments)
		if err != nil {
			return marshalJSONRPCAppError(id, err)
		}
		return marshalJSONRPCResult(id, res)
	default:
		return marshalJSONRPCError(id, -32601, "METHOD_NOT_FOUND")
	}
}

func marshalJSONRPCResult(id json.RawMessage, result any) ([]byte, error) {
	return json.Marshal(mcpJSONRPCResponse{
		JSONRPC: "2.0",
		ID:      id,
		Result:  result,
	})
}

func marshalJSONRPCError(id json.RawMessage, code int, msg string) ([]byte, error) {
	return json.Marshal(mcpJSONRPCResponse{
		JSONRPC: "2.0",
		ID:      id,
		Error:   &mcpJSONRPCError{Code: code, Message: msg},
	})
}

func marshalJSONRPCAppError(id json.RawMessage, err error) ([]byte, error) {
	code := -32000
	msg := ErrToolFailed
	if appErr, ok := AsAppError(err); ok {
		msg = appErr.Code
		switch appErr.Code {
		case ErrDenied, ErrUnauthorized:
			code = -32001
		case ErrInvalidInput:
			code = -32602
		case ErrUnexpectedTool:
			code = -32601
		}
	}
	return marshalJSONRPCError(id, code, msg)
}

func nullIfEmpty(id json.RawMessage) json.RawMessage {
	if len(id) == 0 {
		return json.RawMessage("null")
	}
	return id
}

func trimLeftSpace(b []byte) []byte {
	for len(b) > 0 && (b[0] == ' ' || b[0] == '\t' || b[0] == '\n' || b[0] == '\r') {
		b = b[1:]
	}
	return b
}

// MCPServerToTools adapts every tool registered on server into a host-authorized
// *Tool suitable for NewAgent, preserving Authorize, Write/Approval guardrails,
// output caps, call budgets, timeouts, and AgentMiddleware compatibility.
func MCPServerToTools(server *InMemoryMCPServer) ([]*Tool, error) {
	if server == nil {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "nil mcp server"}
	}
	out := make([]*Tool, 0, len(server.tools))
	for _, entry := range server.tools {
		t := entry
		var outputSchema map[string]any
		if t.output != nil {
			outputSchema = exportJSONSchema(t.output)
		}
		var approvalCopy *ToolApproval
		if t.approval != nil {
			cp := *t.approval
			approvalCopy = &cp
		}
		adapted, err := NewTool(ToolSpec{
			Name:        t.def.Name,
			Description: t.def.Description,
			Parameters:  exportJSONSchema(t.params),
			Output:      outputSchema,
			Write:       t.def.Write || (approvalCopy != nil && approvalCopy.Write),
			Approval:    approvalCopy,
			Authorize:   t.def.Authorize,
			Execute: func(ctx context.Context, tc ToolContext, args map[string]any) (any, error) {
				if err := runCheckAccess(ctx, server.checkAccess); err != nil {
					return nil, err
				}
				res, err := server.executeBounded(ctx, ToolContext{
					Principal:      tc.Principal,
					CheckAccess:    tc.CheckAccess,
					IdempotencyKey: tc.IdempotencyKey,
				}, t, args)
				if err != nil {
					return nil, err
				}
				if err := runCheckAccess(ctx, server.checkAccess); err != nil {
					return nil, err
				}
				return json.RawMessage(res.RawJSON), nil
			},
		})
		if err != nil {
			return nil, err
		}
		out = append(out, adapted)
	}
	return out, nil
}
