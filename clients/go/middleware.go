package dshapp

import (
	"context"
	"slices"
)

// ToolCallInfo carries the metadata and arguments for a tool invocation wrapped
// by AgentMiddleware.WrapToolCall.
type ToolCallInfo struct {
	Turn      int
	CallID    string
	Tool      *Tool
	Principal Principal
	Args      map[string]any
}

// ToolCallFunc invokes the next layer in the tool-call middleware chain.
type ToolCallFunc func(ctx context.Context, info ToolCallInfo) (any, error)

// ModelCallFunc invokes the next layer in the model-call middleware chain.
type ModelCallFunc func(ctx context.Context, req ModelRequest) (ModelResponse, error)

// AgentMiddleware intercepts tool visibility, tool execution, and model calls
// during Agent.RunStream and Agent.ResumeApproval.
type AgentMiddleware struct {
	// FilterTools dynamically narrows the tools exposed to the model for a turn.
	// Filtered-out tools are also rejected if the model attempts to call them.
	FilterTools func(ctx context.Context, who Principal, tools []*Tool) ([]*Tool, error)
	// WrapToolCall wraps tool invocation in onion order.
	WrapToolCall func(ctx context.Context, info ToolCallInfo, next ToolCallFunc) (any, error)
	// WrapModelCall wraps model generation in onion order.
	WrapModelCall func(ctx context.Context, req ModelRequest, next ModelCallFunc) (ModelResponse, error)
}

// NewToolAllowlistMiddleware builds an AgentMiddleware that restricts both
// model-visible tools and tool execution when resolveAllowed returns restricted=true.
// Errors or nil callbacks fail closed with ErrDenied.
func NewToolAllowlistMiddleware(resolveAllowed func(ctx context.Context, who Principal) ([]string, bool, error)) AgentMiddleware {
	check := func(ctx context.Context, who Principal) (map[string]bool, bool, error) {
		if err := checkContextAborted(ctx); err != nil {
			return nil, true, err
		}
		if resolveAllowed == nil {
			return nil, true, &AppError{Code: ErrDenied}
		}
		allowed, restricted, err := resolveAllowed(ctx, who)
		if err != nil {
			if ctx.Err() != nil {
				return nil, true, &AppError{Code: ErrAborted}
			}
			if appErr, ok := AsAppError(err); ok {
				return nil, true, &AppError{Code: appErr.Code}
			}
			return nil, true, &AppError{Code: ErrDenied}
		}
		if !restricted {
			return nil, false, nil
		}
		set := make(map[string]bool, len(allowed))
		for _, name := range allowed {
			set[name] = true
		}
		return set, true, nil
	}

	return AgentMiddleware{
		FilterTools: func(ctx context.Context, who Principal, tools []*Tool) ([]*Tool, error) {
			allowedSet, restricted, err := check(ctx, who)
			if err != nil {
				return nil, err
			}
			if !restricted {
				return slices.Clone(tools), nil
			}
			filtered := make([]*Tool, 0, len(tools))
			for _, t := range tools {
				if t != nil && allowedSet[t.Name()] {
					filtered = append(filtered, t)
				}
			}
			return filtered, nil
		},
		WrapToolCall: func(ctx context.Context, info ToolCallInfo, next ToolCallFunc) (any, error) {
			if info.Tool == nil {
				return nil, &AppError{Code: ErrDenied}
			}
			allowedSet, restricted, err := check(ctx, info.Principal)
			if err != nil {
				return nil, err
			}
			if restricted && !allowedSet[info.Tool.Name()] {
				return nil, &AppError{Code: ErrDenied, Detail: info.Tool.Name()}
			}
			return next(ctx, info)
		},
	}
}
