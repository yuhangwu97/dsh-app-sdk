package dshapp

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"reflect"
	"sort"
	"strings"
	"unicode/utf8"
)

// MaskAction defines how a matched sensitive field is transformed.
type MaskAction string

const (
	MaskRedact   MaskAction = "redact"
	MaskKeepTail MaskAction = "keep_tail"
	MaskHash     MaskAction = "hash"
	MaskDrop     MaskAction = "drop"
)

const redactedMaskLiteral = "[REDACTED]"

// FieldMaskRule configures masking for a field name or dot-separated path.
type FieldMaskRule struct {
	Field    string     `json:"field"`
	Action   MaskAction `json:"action"`
	KeepTail int        `json:"keepTail,omitempty"`
}

// FieldMaskingPolicy holds ordered masking rules applied recursively to maps and slices.
type FieldMaskingPolicy struct {
	Rules []FieldMaskRule `json:"rules"`
}

// NewFieldMaskingPolicy validates rules and constructs a FieldMaskingPolicy.
func NewFieldMaskingPolicy(rules ...FieldMaskRule) (*FieldMaskingPolicy, error) {
	cleaned := make([]FieldMaskRule, len(rules))
	for i, r := range rules {
		if !validText(r.Field) {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "mask rule field required"}
		}
		switch r.Action {
		case MaskRedact, MaskHash, MaskDrop:
		case MaskKeepTail:
			if r.KeepTail < 0 {
				return nil, &AppError{Code: ErrInvalidInput, Detail: "mask keepTail must be non-negative"}
			}
		default:
			return nil, &AppError{Code: ErrInvalidInput, Detail: "invalid mask action"}
		}
		cleaned[i] = r
	}
	return &FieldMaskingPolicy{Rules: cleaned}, nil
}

// MaskMap recursively masks a copy of data according to p without mutating data.
func (p *FieldMaskingPolicy) MaskMap(data map[string]any) map[string]any {
	if data == nil {
		return nil
	}
	return p.maskMapAt(data, "")
}

// MaskValue recursively masks maps and slices inside v without mutating v.
func (p *FieldMaskingPolicy) MaskValue(v any) any {
	return p.maskValueAt(v, "")
}

func (p *FieldMaskingPolicy) matchRule(key, path string) (FieldMaskRule, bool) {
	if p == nil || len(p.Rules) == 0 {
		return FieldMaskRule{}, false
	}
	for _, r := range p.Rules {
		if strings.ContainsRune(r.Field, '.') {
			if r.Field == path {
				return r, true
			}
		} else if r.Field == key {
			return r, true
		}
	}
	return FieldMaskRule{}, false
}

func (p *FieldMaskingPolicy) maskMapAt(data map[string]any, prefix string) map[string]any {
	out := make(map[string]any, len(data))
	for k, v := range data {
		path := k
		if prefix != "" {
			path = prefix + "." + k
		}
		if rule, matched := p.matchRule(k, path); matched {
			if rule.Action == MaskDrop {
				continue
			}
			out[k] = applyMaskAction(rule, v)
			continue
		}
		out[k] = p.maskValueAt(v, path)
	}
	return out
}

func (p *FieldMaskingPolicy) maskValueAt(v any, path string) any {
	if v == nil {
		return nil
	}
	switch x := v.(type) {
	case map[string]any:
		return p.maskMapAt(x, path)
	case []any:
		cp := make([]any, len(x))
		for i, item := range x {
			cp[i] = p.maskValueAt(item, path)
		}
		return cp
	}

	rv := reflect.ValueOf(v)
	switch rv.Kind() {
	case reflect.Slice:
		if rv.IsNil() {
			return nil
		}
		cp := make([]any, rv.Len())
		for i := 0; i < rv.Len(); i++ {
			cp[i] = p.maskValueAt(rv.Index(i).Interface(), path)
		}
		return cp
	case reflect.Map:
		if rv.IsNil() {
			return nil
		}
		if rv.Type().Key().Kind() == reflect.String {
			m := make(map[string]any, rv.Len())
			iter := rv.MapRange()
			for iter.Next() {
				m[iter.Key().String()] = iter.Value().Interface()
			}
			return p.maskMapAt(m, path)
		}
	}
	return v
}

func applyMaskAction(rule FieldMaskRule, v any) any {
	switch rule.Action {
	case MaskRedact:
		return redactedMaskLiteral
	case MaskKeepTail:
		if v == nil {
			return redactedMaskLiteral
		}
		var s string
		if str, ok := v.(string); ok {
			s = str
		} else {
			s = fmt.Sprint(v)
		}
		runes := []rune(s)
		if rule.KeepTail <= 0 {
			return redactedMaskLiteral
		}
		if len(runes) <= rule.KeepTail {
			return strings.Repeat("*", len(runes))
		}
		return strings.Repeat("*", len(runes)-rule.KeepTail) + string(runes[len(runes)-rule.KeepTail:])
	case MaskHash:
		var payload []byte
		if s, ok := v.(string); ok {
			payload = []byte(s)
		} else {
			payload = canonicalValueBytes(v)
		}
		sum := sha256.Sum256(payload)
		return "sha256:" + hex.EncodeToString(sum[:])
	case MaskDrop:
		return nil
	default:
		// Fail closed on unrecognized actions.
		return redactedMaskLiteral
	}
}

// NewFieldMaskingMiddleware returns an AgentMiddleware whose WrapToolCall
// resolves a FieldMaskingPolicy for (who, toolName) and masks tool outputs
// before they reach the model or UI. Errors or nil resolve callbacks fail closed.
func NewFieldMaskingMiddleware(resolve func(ctx context.Context, who Principal, toolName string) (*FieldMaskingPolicy, error)) AgentMiddleware {
	return AgentMiddleware{
		WrapToolCall: func(ctx context.Context, info ToolCallInfo, next ToolCallFunc) (any, error) {
			if err := checkContextAborted(ctx); err != nil {
				return nil, err
			}
			if resolve == nil || info.Tool == nil {
				return nil, &AppError{Code: ErrDenied}
			}
			policy, err := resolve(ctx, info.Principal, info.Tool.Name())
			if err != nil {
				if ctx.Err() != nil {
					return nil, &AppError{Code: ErrAborted}
				}
				if appErr, ok := AsAppError(err); ok {
					return nil, &AppError{Code: appErr.Code, Detail: info.Tool.Name()}
				}
				return nil, &AppError{Code: ErrDenied, Detail: info.Tool.Name()}
			}

			res, err := next(ctx, info)
			if err != nil {
				return nil, err
			}
			if policy == nil || len(policy.Rules) == 0 {
				return res, nil
			}

			if rawStr, ok := res.(string); ok {
				var decoded any
				if json.Unmarshal([]byte(rawStr), &decoded) == nil {
					masked := policy.MaskValue(decoded)
					maskedBytes, mErr := json.Marshal(masked)
					if mErr != nil || !utf8.Valid(maskedBytes) {
						return nil, &AppError{Code: ErrInvalidOutput, Detail: info.Tool.Name()}
					}
					return string(maskedBytes), nil
				}
				return res, nil
			}
			return policy.MaskValue(res), nil
		},
	}
}

// PolicyFingerprint computes a deterministic canonical SHA-256 hex digest over parts.
func PolicyFingerprint(parts ...any) string {
	data := canonicalValueBytes(parts)
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// VerifyPolicyFingerprint compares expected and actual fingerprints in constant
// time and returns *AppError{Code: "DENIED"} if expected is empty or mismatched.
func VerifyPolicyFingerprint(expected, actual string) error {
	if !validText(expected) || !validText(actual) {
		return &AppError{Code: ErrDenied, Detail: "policy fingerprint mismatch"}
	}
	if subtle.ConstantTimeCompare([]byte(expected), []byte(actual)) != 1 {
		return &AppError{Code: ErrDenied, Detail: "policy fingerprint mismatch"}
	}
	return nil
}

func canonicalValueBytes(v any) []byte {
	normalized := canonicalizeValue(v)
	data, err := json.Marshal(normalized)
	if err != nil {
		return []byte(fmt.Sprintf("%#v", normalized))
	}
	return data
}

func canonicalizeValue(v any) any {
	if v == nil {
		return nil
	}
	switch x := v.(type) {
	case string, bool, int, int8, int16, int32, int64, uint, uint8, uint16, uint32, uint64, float32, float64, json.Number:
		return x
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			out[k] = canonicalizeValue(val)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, item := range x {
			out[i] = canonicalizeValue(item)
		}
		return out
	}

	rv := reflect.ValueOf(v)
	switch rv.Kind() {
	case reflect.Pointer, reflect.Interface:
		if rv.IsNil() {
			return nil
		}
		return canonicalizeValue(rv.Elem().Interface())
	case reflect.Slice, reflect.Array:
		out := make([]any, rv.Len())
		for i := 0; i < rv.Len(); i++ {
			out[i] = canonicalizeValue(rv.Index(i).Interface())
		}
		return out
	case reflect.Map:
		if rv.IsNil() {
			return nil
		}
		out := make(map[string]any, rv.Len())
		iter := rv.MapRange()
		for iter.Next() {
			out[fmt.Sprint(iter.Key().Interface())] = canonicalizeValue(iter.Value().Interface())
		}
		return out
	case reflect.Struct:
		// Use JSON marshaling when supported to respect struct tags, falling back to sorted field map.
		if raw, err := json.Marshal(v); err == nil {
			var decoded any
			if json.Unmarshal(raw, &decoded) == nil {
				return decoded
			}
		}
		rt := rv.Type()
		out := make(map[string]any, rt.NumField())
		var names []string
		for i := 0; i < rt.NumField(); i++ {
			f := rt.Field(i)
			if !f.IsExported() {
				continue
			}
			names = append(names, f.Name)
			out[f.Name] = canonicalizeValue(rv.Field(i).Interface())
		}
		sort.Strings(names)
		return out
	default:
		return fmt.Sprint(v)
	}
}
