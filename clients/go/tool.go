package dshapp

import (
	"context"
	"encoding/json"
	"math"
	"reflect"
	"slices"
	"unicode/utf8"
)

const (
	maxToolSchemaDepth = 4
	maxToolObjectKeys  = 32
	maxToolTotalKeys   = 64
	maxToolOutputBytes = 64_000
)

var (
	forbiddenSchemaKeys = map[string]bool{
		"__proto__":   true,
		"constructor": true,
		"prototype":   true,
	}
	unsupportedSchemaKeywords = []string{
		"$ref", "anyOf", "oneOf", "allOf", "not",
		"prefixItems", "patternProperties", "propertyNames",
	}
)

// ToolSpec defines a host-owned in-process business tool.
type ToolSpec struct {
	Name        string
	Description string
	// Parameters is a bounded JSON Schema object defining accepted input fields.
	// A nil or empty map defines a tool taking an empty JSON object {}.
	Parameters map[string]any
	// Output is an optional bounded JSON Schema validating the marshaled tool result.
	Output map[string]any
	// Authorize checks whether Principal may invoke this tool with validated args.
	// Only an explicit (true, nil) permits execution.
	Authorize func(ctx context.Context, principal Principal, args map[string]any) (bool, error)
	// Execute performs the business action after authorization and CheckAccess pass.
	Execute func(ctx context.Context, tc ToolContext, args map[string]any) (any, error)
	// Write marks this tool as a state-mutating write tool for ValidateWriteTools.
	Write bool
	// Approval configures optional tool-level HITL approval, SoD, and idempotency.
	Approval *ToolApproval
}

// Tool is a compiled, schema-validated, host-authorized in-process business tool.
type Tool struct {
	name        string
	description string
	rawParams   map[string]any
	params      *compiledSchemaNode
	output      *compiledSchemaNode
	authorize   func(ctx context.Context, principal Principal, args map[string]any) (bool, error)
	execute     func(ctx context.Context, tc ToolContext, args map[string]any) (any, error)
	write       bool
	approval    *ToolApproval
}

type compiledSchemaNode struct {
	typ         string
	description string
	required    bool
	enum        []any
	hasConst    bool
	constVal    any
	properties  map[string]*compiledSchemaNode
	items       *compiledSchemaNode
}

type schemaCompileState struct {
	totalKeys int
}

// NewTool validates and compiles a ToolSpec into a reusable in-process Tool.
func NewTool(spec ToolSpec) (*Tool, error) {
	if !toolName.MatchString(spec.Name) {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "tool name"}
	}
	if !validText(spec.Description) {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "tool description"}
	}
	if spec.Authorize == nil || spec.Execute == nil {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "tool authorize and execute callbacks required"}
	}

	rawParams := spec.Parameters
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
	if len(spec.Output) > 0 {
		outputNode, err = compileValueNode(spec.Output, "output", 0, &schemaCompileState{})
		if err != nil {
			return nil, err
		}
	}

	var approvalCopy *ToolApproval
	if spec.Approval != nil {
		cp := *spec.Approval
		approvalCopy = &cp
	}

	return &Tool{
		name:        spec.Name,
		description: spec.Description,
		rawParams:   exportJSONSchema(paramsNode),
		params:      paramsNode,
		output:      outputNode,
		authorize:   spec.Authorize,
		execute:     spec.Execute,
		write:       spec.Write || (approvalCopy != nil && approvalCopy.Write),
		approval:    approvalCopy,
	}, nil
}

// Name returns the tool's validated identifier.
func (t *Tool) Name() string { return t.name }

// Description returns the tool's description.
func (t *Tool) Description() string { return t.description }

// Parameters returns a fresh deep copy of the tool's compiled JSON Schema.
func (t *Tool) Parameters() map[string]any {
	return exportJSONSchema(t.params)
}

// Invoke validates arguments, verifies caller identity and host authorization,
// runs the CheckAccess TOCTOU hook both before and after Execute, enforces the
// 64KB JSON output cap, and suppresses any raw internal error leakage.
func (t *Tool) Invoke(ctx context.Context, tc ToolContext, args map[string]any) (string, error) {
	if t == nil {
		return "", &AppError{Code: ErrInvalidInput, Detail: "nil tool"}
	}
	if err := checkContextAborted(ctx); err != nil {
		return "", err
	}
	if args == nil {
		args = map[string]any{}
	}
	validatedArgs, err := validateObjectArgs(args, t.params, t.name)
	if err != nil {
		return "", err
	}
	principal, err := ValidatePrincipal(tc.Principal)
	if err != nil {
		return "", err
	}

	allowed, err := t.authorize(ctx, principal, cloneMap(validatedArgs))
	if err != nil {
		if ctx.Err() != nil {
			return "", &AppError{Code: ErrAborted}
		}
		if appErr, ok := AsAppError(err); ok && (appErr.Code == ErrDenied || appErr.Code == ErrAborted) {
			return "", &AppError{Code: appErr.Code, Detail: t.name}
		}
		return "", &AppError{Code: ErrDenied, Detail: t.name}
	}
	if !allowed {
		return "", &AppError{Code: ErrDenied, Detail: t.name}
	}

	// TOCTOU check before executing side effects.
	if err := runCheckAccess(ctx, tc.CheckAccess); err != nil {
		return "", err
	}

	execCtx := ToolContext{
		Principal:      principal,
		CheckAccess:    tc.CheckAccess,
		IdempotencyKey: tc.IdempotencyKey,
	}
	result, err := t.execute(ctx, execCtx, cloneMap(validatedArgs))
	if err != nil {
		if ctx.Err() != nil {
			return "", &AppError{Code: ErrAborted}
		}
		if appErr, ok := AsAppError(err); ok {
			// Preserve only the safe SDK code, never forward raw arbitrary details.
			return "", &AppError{Code: appErr.Code, Detail: t.name}
		}
		return "", &AppError{Code: ErrToolFailed, Detail: t.name}
	}

	// TOCTOU re-verification after Execute before returning data to caller/model.
	if err := runCheckAccess(ctx, tc.CheckAccess); err != nil {
		return "", err
	}

	return t.validateAndMarshalOutput(result)
}

func (t *Tool) validateAndMarshalOutput(result any) (string, error) {
	raw, err := json.Marshal(result)
	if err != nil || len(raw) == 0 || len(raw) > maxToolOutputBytes || !utf8.Valid(raw) {
		return "", &AppError{Code: ErrInvalidOutput, Detail: t.name}
	}

	if t.output != nil {
		var decoded any
		if err := json.Unmarshal(raw, &decoded); err != nil {
			return "", &AppError{Code: ErrInvalidOutput, Detail: t.name}
		}
		if _, err := validateValueNode(decoded, t.output, t.name, ErrInvalidOutput); err != nil {
			return "", err
		}
	}

	return string(raw), nil
}

func compileRootObjectSchema(raw map[string]any) (*compiledSchemaNode, error) {
	if raw == nil {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "Unsupported tool parameter schema"}
	}
	state := &schemaCompileState{}
	props, err := compilePropertyMap(raw, "", 0, state)
	if err != nil {
		return nil, err
	}
	desc, _ := raw["description"].(string)
	return &compiledSchemaNode{
		typ:         "object",
		description: desc,
		properties:  props,
	}, nil
}

func assertSupportedKeywords(node map[string]any, path string) error {
	for _, kw := range unsupportedSchemaKeywords {
		if _, exists := node[kw]; exists {
			return &AppError{Code: ErrInvalidInput, Detail: "Unsupported tool parameter schema: " + path}
		}
	}
	return nil
}

func compilePropertyMap(raw map[string]any, path string, depth int, state *schemaCompileState) (map[string]*compiledSchemaNode, error) {
	if err := assertSupportedKeywords(raw, path); err != nil {
		return nil, err
	}
	typ, _ := raw["type"].(string)
	rawProps, ok := raw["properties"].(map[string]any)
	if typ != "object" || !ok {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "Unsupported tool parameter schema: " + path}
	}
	if ap, exists := raw["additionalProperties"]; exists {
		apBool, ok := ap.(bool)
		if !ok || apBool {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "Open object tool parameters are not supported: " + path}
		}
	}
	if len(rawProps) > maxToolObjectKeys {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "Too many tool parameter keys: " + path}
	}
	state.totalKeys += len(rawProps)
	if state.totalKeys > maxToolTotalKeys {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "Too many tool parameter keys: " + path}
	}

	reqSet := make(map[string]bool)
	if reqRaw, exists := raw["required"]; exists {
		switch reqs := reqRaw.(type) {
		case []string:
			for _, name := range reqs {
				reqSet[name] = true
			}
		case []any:
			for _, item := range reqs {
				if name, ok := item.(string); ok {
					reqSet[name] = true
				}
			}
		default:
			return nil, &AppError{Code: ErrInvalidInput, Detail: "Invalid required list: " + path}
		}
	}

	compiled := make(map[string]*compiledSchemaNode, len(rawProps))
	for name, prop := range rawProps {
		if forbiddenSchemaKeys[name] || !validText(name) {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "Unsupported tool parameter name: " + name}
		}
		childPath := name
		if path != "" {
			childPath = path + "." + name
		}
		node, err := compileValueNode(prop, childPath, depth, state)
		if err != nil {
			return nil, err
		}
		if reqSet[name] {
			node.required = true
		}
		compiled[name] = node
	}
	for reqName := range reqSet {
		if _, exists := compiled[reqName]; !exists {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "Required parameter missing from properties: " + reqName}
		}
	}
	return compiled, nil
}

func compileValueNode(raw any, path string, depth int, state *schemaCompileState) (*compiledSchemaNode, error) {
	nodeMap, ok := raw.(map[string]any)
	if !ok || nodeMap == nil {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "Unsupported tool parameter schema: " + path}
	}
	if err := assertSupportedKeywords(nodeMap, path); err != nil {
		return nil, err
	}
	typ, ok := nodeMap["type"].(string)
	if !ok {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "Unsupported tool parameter type: " + path}
	}
	desc, _ := nodeMap["description"].(string)

	switch typ {
	case "string", "integer", "number", "boolean":
		node := &compiledSchemaNode{typ: typ, description: desc}
		if enumRaw, exists := nodeMap["enum"]; exists {
			enumVals, ok := toAnySlice(enumRaw)
			if !ok || len(enumVals) == 0 {
				return nil, &AppError{Code: ErrInvalidInput, Detail: "Unsupported tool parameter enum: " + path}
			}
			cleaned := make([]any, len(enumVals))
			for i, entry := range enumVals {
				v, ok := normalizeScalar(typ, entry)
				if !ok {
					return nil, &AppError{Code: ErrInvalidInput, Detail: "Unsupported tool parameter enum: " + path}
				}
				cleaned[i] = v
			}
			node.enum = cleaned
		}
		if constRaw, exists := nodeMap["const"]; exists {
			v, ok := normalizeScalar(typ, constRaw)
			if !ok {
				return nil, &AppError{Code: ErrInvalidInput, Detail: "Unsupported tool parameter const: " + path}
			}
			node.hasConst = true
			node.constVal = v
		}
		return node, nil

	case "object":
		if depth+1 > maxToolSchemaDepth {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "Tool parameter nesting exceeds depth limit: " + path}
		}
		props, err := compilePropertyMap(nodeMap, path, depth+1, state)
		if err != nil {
			return nil, err
		}
		return &compiledSchemaNode{
			typ:         "object",
			description: desc,
			properties:  props,
		}, nil

	case "array":
		if depth+1 > maxToolSchemaDepth {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "Tool parameter nesting exceeds depth limit: " + path}
		}
		itemsRaw, ok := nodeMap["items"].(map[string]any)
		if !ok || itemsRaw == nil {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "Array tool parameters require typed items: " + path}
		}
		items, err := compileValueNode(itemsRaw, path+"[]", depth+1, state)
		if err != nil {
			return nil, err
		}
		return &compiledSchemaNode{
			typ:         "array",
			description: desc,
			items:       items,
		}, nil

	default:
		return nil, &AppError{Code: ErrInvalidInput, Detail: "Unsupported tool parameter type: " + path}
	}
}

func exportJSONSchema(node *compiledSchemaNode) map[string]any {
	if node == nil {
		return nil
	}
	out := map[string]any{"type": node.typ}
	if node.description != "" {
		out["description"] = node.description
	}
	if len(node.enum) > 0 {
		out["enum"] = slices.Clone(node.enum)
	}
	if node.hasConst {
		out["const"] = node.constVal
	}
	if node.typ == "object" {
		props := make(map[string]any, len(node.properties))
		var req []string
		for name, child := range node.properties {
			props[name] = exportJSONSchema(child)
			if child.required {
				req = append(req, name)
			}
		}
		slices.Sort(req)
		out["properties"] = props
		out["additionalProperties"] = false
		if len(req) > 0 {
			out["required"] = req
		}
	}
	if node.typ == "array" && node.items != nil {
		out["items"] = exportJSONSchema(node.items)
	}
	return out
}

func validateObjectArgs(args map[string]any, schema *compiledSchemaNode, name string) (map[string]any, error) {
	val, err := validateValueNode(args, schema, name, ErrInvalidInput)
	if err != nil {
		return nil, err
	}
	out, ok := val.(map[string]any)
	if !ok {
		return nil, &AppError{Code: ErrInvalidInput, Detail: name}
	}
	return out, nil
}

func validateValueNode(value any, node *compiledSchemaNode, name string, errCode string) (any, error) {
	fail := func() (any, error) {
		return nil, &AppError{Code: errCode, Detail: name}
	}
	switch node.typ {
	case "string", "integer", "number", "boolean":
		v, ok := normalizeScalar(node.typ, value)
		if !ok {
			return fail()
		}
		if len(node.enum) > 0 && !containsScalar(node.enum, v) {
			return fail()
		}
		if node.hasConst && !scalarsEqual(node.constVal, v) {
			return fail()
		}
		return v, nil

	case "object":
		m, ok := value.(map[string]any)
		if !ok || m == nil {
			return fail()
		}
		// Reject unknown keys strictly.
		for k := range m {
			if _, exists := node.properties[k]; !exists {
				return fail()
			}
		}
		out := make(map[string]any, len(m))
		for k, propSchema := range node.properties {
			rawVal, exists := m[k]
			if !exists {
				if propSchema.required {
					return fail()
				}
				continue
			}
			cleanVal, err := validateValueNode(rawVal, propSchema, name, errCode)
			if err != nil {
				return nil, err
			}
			out[k] = cleanVal
		}
		return out, nil

	case "array":
		items, ok := toAnySlice(value)
		if !ok {
			return fail()
		}
		out := make([]any, len(items))
		for i, item := range items {
			cleanItem, err := validateValueNode(item, node.items, name, errCode)
			if err != nil {
				return nil, err
			}
			out[i] = cleanItem
		}
		return out, nil

	default:
		return fail()
	}
}

func normalizeScalar(typ string, value any) (any, bool) {
	switch typ {
	case "string":
		s, ok := value.(string)
		if !ok || !utf8.ValidString(s) {
			return nil, false
		}
		return s, true
	case "boolean":
		b, ok := value.(bool)
		return b, ok
	case "integer":
		switch v := value.(type) {
		case int:
			return int64(v), true
		case int8:
			return int64(v), true
		case int16:
			return int64(v), true
		case int32:
			return int64(v), true
		case int64:
			return v, true
		case uint:
			if uint64(v) > math.MaxInt64 {
				return nil, false
			}
			return int64(v), true
		case uint8:
			return int64(v), true
		case uint16:
			return int64(v), true
		case uint32:
			return int64(v), true
		case uint64:
			if v > math.MaxInt64 {
				return nil, false
			}
			return int64(v), true
		case float32:
			f := float64(v)
			if math.IsNaN(f) || math.IsInf(f, 0) || math.Trunc(f) != f || f < math.MinInt64 || f >= math.MaxInt64 {
				return nil, false
			}
			if f == 0 && math.Signbit(f) {
				return nil, false
			}
			return int64(f), true
		case float64:
			if math.IsNaN(v) || math.IsInf(v, 0) || math.Trunc(v) != v || v < math.MinInt64 || v >= math.MaxInt64 {
				return nil, false
			}
			if v == 0 && math.Signbit(v) {
				return nil, false
			}
			return int64(v), true
		case json.Number:
			i, err := v.Int64()
			if err != nil {
				return nil, false
			}
			return i, true
		default:
			return nil, false
		}
	case "number":
		switch v := value.(type) {
		case int:
			return float64(v), true
		case int8:
			return float64(v), true
		case int16:
			return float64(v), true
		case int32:
			return float64(v), true
		case int64:
			return float64(v), true
		case uint:
			return float64(v), true
		case uint8:
			return float64(v), true
		case uint16:
			return float64(v), true
		case uint32:
			return float64(v), true
		case uint64:
			return float64(v), true
		case float32:
			f := float64(v)
			if math.IsNaN(f) || math.IsInf(f, 0) || (f == 0 && math.Signbit(f)) {
				return nil, false
			}
			return f, true
		case float64:
			if math.IsNaN(v) || math.IsInf(v, 0) || (v == 0 && math.Signbit(v)) {
				return nil, false
			}
			return v, true
		case json.Number:
			f, err := v.Float64()
			if err != nil || math.IsNaN(f) || math.IsInf(f, 0) || (f == 0 && math.Signbit(f)) {
				return nil, false
			}
			return f, true
		default:
			return nil, false
		}
	default:
		return nil, false
	}
}

func scalarsEqual(a, b any) bool {
	if a == b {
		return true
	}
	af, aok := asFloat64(a)
	bf, bok := asFloat64(b)
	return aok && bok && af == bf
}

func asFloat64(v any) (float64, bool) {
	switch x := v.(type) {
	case int64:
		return float64(x), true
	case float64:
		return x, true
	default:
		return 0, false
	}
}

func containsScalar(list []any, target any) bool {
	for _, item := range list {
		if scalarsEqual(item, target) {
			return true
		}
	}
	return false
}

func toAnySlice(v any) ([]any, bool) {
	if v == nil {
		return nil, false
	}
	if s, ok := v.([]any); ok {
		return s, true
	}
	rv := reflect.ValueOf(v)
	if rv.Kind() != reflect.Slice {
		return nil, false
	}
	if rv.IsNil() {
		return nil, false
	}
	out := make([]any, rv.Len())
	for i := 0; i < rv.Len(); i++ {
		out[i] = rv.Index(i).Interface()
	}
	return out, true
}

func cloneMap(in map[string]any) map[string]any {
	if in == nil {
		return nil
	}
	out := make(map[string]any, len(in))
	for k, v := range in {
		out[k] = cloneValue(v)
	}
	return out
}

func cloneValue(v any) any {
	switch x := v.(type) {
	case map[string]any:
		return cloneMap(x)
	case []any:
		cp := make([]any, len(x))
		for i, item := range x {
			cp[i] = cloneValue(item)
		}
		return cp
	default:
		return v
	}
}
