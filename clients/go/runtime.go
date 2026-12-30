package dshapp

import (
	"context"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Standard DSH App SDK error codes shared across the in-process runtime,
// knowledge store, durable workflows and local DSH bridge.
const (
	ErrInvalidInput         = "INVALID_INPUT"
	ErrInvalidOutput        = "INVALID_OUTPUT"
	ErrDenied               = "DENIED"
	ErrUnauthorized         = "UNAUTHORIZED"
	ErrToolFailed           = "TOOL_FAILED"
	ErrModelUnavailable     = "MODEL_UNAVAILABLE"
	ErrModelLimit           = "MODEL_LIMIT"
	ErrMissingReceipt       = "MISSING_RECEIPT"
	ErrInsufficientEvidence = "INSUFFICIENT_EVIDENCE"
	ErrAborted              = "ABORTED"
	ErrRuntimeFailed        = "RUNTIME_FAILED"
	ErrRevisionConflict     = "REVISION_CONFLICT"
	ErrNotConfigured        = "NOT_CONFIGURED"
	ErrUnexpectedTool       = "UNEXPECTED_TOOL"
)

// AppError represents a structured, safe SDK error whose Code can be exposed
// across trust boundaries without leaking sensitive internal state.
type AppError struct {
	Code   string
	Detail string
}

// NewAppError constructs an AppError with a standard SDK error code and optional safe detail.
func NewAppError(code string, detail ...string) *AppError {
	d := ""
	if len(detail) > 0 {
		d = detail[0]
	}
	return &AppError{Code: code, Detail: d}
}

func (e *AppError) Error() string {
	if e == nil {
		return ""
	}
	if e.Detail != "" {
		return e.Code + " · " + e.Detail
	}
	return e.Code
}

// AsAppError reports whether err wraps an *AppError and returns it.
func AsAppError(err error) (*AppError, bool) {
	var appErr *AppError
	if errors.As(err, &appErr) && appErr != nil {
		return appErr, true
	}
	return nil, false
}

// HasErrorCode reports whether err wraps an *AppError with the given code.
func HasErrorCode(err error, code string) bool {
	appErr, ok := AsAppError(err)
	return ok && appErr.Code == code
}

// Principal identifies the authenticated tenant and user for host-side
// authorization, knowledge ACL checks, and durable workflow ownership.
type Principal struct {
	Tenant string `json:"tenant"`
	User   string `json:"user"`
}

// ValidatePrincipal checks that both Tenant and User are non-empty, valid UTF-8
// strings containing non-whitespace characters. Empty or whitespace-only values
// fail with *AppError{Code: "DENIED"}.
func ValidatePrincipal(p Principal) (Principal, error) {
	if !validText(p.Tenant) || !validText(p.User) {
		return Principal{}, &AppError{Code: ErrDenied}
	}
	return Principal{Tenant: p.Tenant, User: p.User}, nil
}

// CheckAccessFunc re-verifies host access (for example session validity or
// revoked permissions) at TOCTOU boundaries before and after side effects.
type CheckAccessFunc func(ctx context.Context) error

// ToolContext carries the validated caller identity, host TOCTOU access hook,
// and optional deterministic idempotency key into a business tool's Execute callback.
type ToolContext struct {
	Principal      Principal
	CheckAccess    CheckAccessFunc
	IdempotencyKey string
}

// Skill holds a host-reviewed instruction set attached to an in-process Agent.
// Skills grant no additional permissions beyond the agent's configured tools.
type Skill struct {
	Name         string `json:"name"`
	Description  string `json:"description"`
	Instructions string `json:"instructions"`
}

func validText(s string) bool {
	return utf8.ValidString(s) && nonempty(s) && !strings.ContainsRune(s, 0)
}

func validSkillName(name string) bool {
	if !validText(name) || utf8.RuneCountInString(name) > 64 || name != strings.ToLower(name) {
		return false
	}
	prevHyphen := true
	for _, r := range name {
		if r == '-' {
			if prevHyphen {
				return false
			}
			prevHyphen = true
			continue
		}
		if !unicode.IsLetter(r) && !unicode.IsNumber(r) {
			return false
		}
		prevHyphen = false
	}
	return !prevHyphen
}

func checkContextAborted(ctx context.Context) error {
	if ctx == nil {
		return &AppError{Code: ErrInvalidInput, Detail: "context required"}
	}
	if ctx.Err() != nil {
		return &AppError{Code: ErrAborted}
	}
	return nil
}

func runCheckAccess(ctx context.Context, check CheckAccessFunc) error {
	if err := checkContextAborted(ctx); err != nil {
		return err
	}
	if check == nil {
		return nil
	}
	if err := check(ctx); err != nil {
		if ctx.Err() != nil {
			return &AppError{Code: ErrAborted}
		}
		if appErr, ok := AsAppError(err); ok {
			return &AppError{Code: appErr.Code}
		}
		return &AppError{Code: ErrDenied}
	}
	return checkContextAborted(ctx)
}
