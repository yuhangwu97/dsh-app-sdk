package dshapp

import (
	"context"
	"encoding/json"
	"math"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"sync"
	"unicode/utf8"
)

var (
	federatedSourceRefPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	degradableSourceErrors    = map[string]bool{
		"UPSTREAM_ERROR":  true,
		ErrModelUnavailable: true,
		"TIMEOUT":         true,
		ErrAborted:        true,
		ErrRuntimeFailed:  true,
		"TENANT_BUSY":     true,
		ErrToolFailed:     true,
	}
	failClosedSourceErrors = map[string]bool{
		ErrDenied:        true,
		ErrUnauthorized:  true,
		ErrInvalidInput:  true,
		ErrInvalidOutput: true,
	}
	forbiddenMetadataKeys = map[string]bool{
		"__proto__":   true,
		"constructor": true,
		"prototype":   true,
	}
)

// HistoryRevalidatingKnowledge is optionally implemented by Knowledge adapters
// that bind their authorization scope to a stable BindingID for history checks.
type HistoryRevalidatingKnowledge interface {
	Knowledge
	RevalidateHistory() bool
	BindingID() string
}

// KnowledgeMember describes one source in a UnifiedKnowledge federation.
// Leave Ref empty for an unnamed source, or set a unique identifier matching
// ^[A-Za-z0-9_-]{1,64}$ to namespace returned citation IDs.
type KnowledgeMember struct {
	Ref       string
	Knowledge Knowledge
}

// DegradedSource reports a non-fatal source failure observed when
// UnifiedKnowledgeOptions.OnSourceError is set to "degrade".
type DegradedSource struct {
	Ref  string `json:"ref,omitempty"`
	Code string `json:"code"`
}

// UnifiedKnowledgeOptions configures a federated UnifiedKnowledge index.
type UnifiedKnowledgeOptions struct {
	Tenant        string
	Sources       []KnowledgeMember
	Local         Knowledge
	Merge         string // "" or "round-robin" (default), or "rrf"
	Rerank        func(ctx context.Context, query string, passages []Passage, who Principal) ([]Passage, error)
	OnSourceError string // "" or "fail" (default), or "degrade"
	OnDegraded    func(DegradedSource)
}

// UnifiedKnowledge federates retrieval across local and remote Knowledge
// sources with deterministic merging, optional fail-closed reranking, and
// opt-in transient degradation.
type UnifiedKnowledge struct {
	tenant            string
	members           []KnowledgeMember
	hasNamed          bool
	merge             string
	rerank            func(ctx context.Context, query string, passages []Passage, who Principal) ([]Passage, error)
	onSourceError     string
	onDegraded        func(DegradedSource)
	revalidateHistory bool
	bindingID         string
}

// NewUnifiedKnowledge validates opts and builds a thread-safe UnifiedKnowledge.
func NewUnifiedKnowledge(opts UnifiedKnowledgeOptions) (*UnifiedKnowledge, error) {
	if !validText(opts.Tenant) {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "tenant required"}
	}
	if len(opts.Sources) > 8 || (len(opts.Sources) == 0 && opts.Local == nil) {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "expected 1-8 sources or local knowledge"}
	}
	merge := opts.Merge
	if merge == "" {
		merge = "round-robin"
	}
	if merge != "round-robin" && merge != "rrf" {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "invalid merge strategy"}
	}
	onSourceError := opts.OnSourceError
	if onSourceError == "" {
		onSourceError = "fail"
	}
	if onSourceError != "fail" && onSourceError != "degrade" {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "invalid onSourceError policy"}
	}

	refs := make(map[string]bool, len(opts.Sources))
	members := make([]KnowledgeMember, 0, len(opts.Sources)+1)
	if opts.Local != nil {
		members = append(members, KnowledgeMember{Knowledge: opts.Local})
	}
	for _, src := range opts.Sources {
		if src.Knowledge == nil {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "knowledge source cannot be nil"}
		}
		if src.Ref != "" {
			if !federatedSourceRefPattern.MatchString(src.Ref) || refs[src.Ref] {
				return nil, &AppError{Code: ErrInvalidInput, Detail: "invalid or duplicate source ref"}
			}
			refs[src.Ref] = true
		}
		members = append(members, KnowledgeMember{Ref: src.Ref, Knowledge: src.Knowledge})
	}

	// Reject duplicate comparable Knowledge instances.
	seenComparable := make([]Knowledge, 0, len(members))
	for _, m := range members {
		rt := reflect.TypeOf(m.Knowledge)
		if rt != nil && rt.Comparable() {
			for _, prev := range seenComparable {
				if prev == m.Knowledge {
					return nil, &AppError{Code: ErrInvalidInput, Detail: "duplicate knowledge source"}
				}
			}
			seenComparable = append(seenComparable, m.Knowledge)
		}
	}

	protectedSource := false
	bindings := make([]any, len(members))
	namedBindings := make([]any, len(members))
	for i, m := range members {
		var binding string
		if hk, ok := m.Knowledge.(HistoryRevalidatingKnowledge); ok && hk.RevalidateHistory() {
			protectedSource = true
			binding = hk.BindingID()
		} else if hk, ok := m.Knowledge.(HistoryRevalidatingKnowledge); ok {
			binding = hk.BindingID()
		}
		bindings[i] = binding
		var refVal any
		if m.Ref != "" {
			refVal = m.Ref
		}
		namedBindings[i] = []any{refVal, binding}
	}

	var bindingID string
	if protectedSource {
		for _, b := range bindings {
			s, _ := b.(string)
			if !validText(s) {
				return nil, &AppError{Code: ErrInvalidInput, Detail: "Protected federation requires source bindings"}
			}
		}
		var historyBinding any = bindings
		if len(refs) > 0 {
			historyBinding = []any{"named-v1", namedBindings}
		}
		bindingID = durableHash([]any{opts.Tenant, historyBinding})
	}

	return &UnifiedKnowledge{
		tenant:            opts.Tenant,
		members:           members,
		hasNamed:          len(refs) > 0,
		merge:             merge,
		rerank:            opts.Rerank,
		onSourceError:     onSourceError,
		onDegraded:        opts.OnDegraded,
		revalidateHistory: protectedSource,
		bindingID:         bindingID,
	}, nil
}

// RevalidateHistory reports whether any member requires verified source bindings.
func (uk *UnifiedKnowledge) RevalidateHistory() bool {
	return uk != nil && uk.revalidateHistory
}

// BindingID returns the deterministic source-binding digest when RevalidateHistory is true.
func (uk *UnifiedKnowledge) BindingID() string {
	if uk == nil {
		return ""
	}
	return uk.bindingID
}

// Search queries all federated sources concurrently under principal, merges and
// deduplicates passages, and optionally runs the fail-closed Rerank callback.
func (uk *UnifiedKnowledge) Search(ctx context.Context, query string, principal Principal, limit int) ([]Passage, error) {
	if uk == nil {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "nil unified knowledge"}
	}
	if err := checkContextAborted(ctx); err != nil {
		return nil, err
	}
	who, err := ValidatePrincipal(principal)
	if err != nil {
		return nil, err
	}
	if who.Tenant != uk.tenant {
		return nil, &AppError{Code: ErrDenied}
	}
	if !utf8.ValidString(query) || strings.ContainsRune(query, 0) {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "invalid query"}
	}
	if limit == 0 {
		limit = defaultKnowledgeLimit
	}
	if limit < 1 || limit > maxKnowledgeLimit {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "Expected limit of 1-50"}
	}

	type sourceOutcome struct {
		index int
		list  []Passage
		err   error
	}
	outcomes := make([]sourceOutcome, len(uk.members))
	var wg sync.WaitGroup
	wg.Add(len(uk.members))
	for i, member := range uk.members {
		go func(idx int, m KnowledgeMember) {
			defer wg.Done()
			passages, sErr := m.Knowledge.Search(ctx, query, who, limit)
			outcomes[idx] = sourceOutcome{index: idx, list: passages, err: sErr}
		}(i, member)
	}
	wg.Wait()

	if err := checkContextAborted(ctx); err != nil {
		return nil, err
	}

	type succeededSource struct {
		index int
		list  []Passage
	}
	type degradedEvent struct {
		ref  string
		code string
		err  error
	}

	var succeeded []succeededSource
	var degraded []degradedEvent

	if uk.onSourceError == "degrade" {
		for _, out := range outcomes {
			if out.err == nil {
				succeeded = append(succeeded, succeededSource{index: out.index, list: out.list})
				continue
			}
			degradable, code := classifyUnifiedSourceError(out.err, ctx.Err() != nil)
			if !degradable {
				if appErr, ok := AsAppError(out.err); ok {
					return nil, appErr
				}
				return nil, &AppError{Code: code}
			}
			degraded = append(degraded, degradedEvent{
				ref:  uk.members[out.index].Ref,
				code: code,
				err:  out.err,
			})
		}
		if len(succeeded) == 0 {
			first := degraded[0]
			if appErr, ok := AsAppError(first.err); ok {
				return nil, appErr
			}
			return nil, &AppError{Code: first.code}
		}
		if uk.onDegraded != nil {
			for _, d := range degraded {
				func() {
					defer func() { _ = recover() }()
					uk.onDegraded(DegradedSource{Ref: d.ref, Code: d.code})
				}()
			}
		}
	} else {
		var firstErr error
		for _, out := range outcomes {
			if out.err != nil {
				degradable, code := classifyUnifiedSourceError(out.err, ctx.Err() != nil)
				if !degradable {
					if appErr, ok := AsAppError(out.err); ok {
						return nil, appErr
					}
					return nil, &AppError{Code: code}
				}
				if firstErr == nil {
					if appErr, ok := AsAppError(out.err); ok {
						firstErr = appErr
					} else {
						firstErr = &AppError{Code: code}
					}
				}
				continue
			}
			succeeded = append(succeeded, succeededSource{index: out.index, list: out.list})
		}
		if firstErr != nil {
			return nil, firstErr
		}
	}

	maxLen := 0
	for _, src := range succeeded {
		if len(src.list) > maxLen {
			maxLen = len(src.list)
		}
	}

	type mergedEntry struct {
		passage   Passage
		score     float64
		firstSeen int
	}
	seen := make(map[string]*mergedEntry)
	seenInSource := make([]map[string]bool, len(succeeded))
	for i := range succeeded {
		seenInSource[i] = make(map[string]bool)
	}
	order := make([]*mergedEntry, 0)
	seq := 0

	for rank := 0; rank < maxLen; rank++ {
		for pos, src := range succeeded {
			if rank >= len(src.list) {
				continue
			}
			item := src.list[rank]
			projected, err := projectUnifiedPassage(item, uk.citationID(item.ID, uk.members[src.index].Ref))
			if err != nil {
				return nil, err
			}
			prev, exists := seen[projected.ID]
			if exists {
				if prev.passage.Revision != projected.Revision ||
					prev.passage.Text != projected.Text ||
					!samePassageMetadata(prev.passage.Metadata, projected.Metadata) {
					return nil, &AppError{Code: ErrInvalidOutput, Detail: "conflicting passage for citation ID"}
				}
			} else {
				prev = &mergedEntry{passage: projected, firstSeen: seq}
				seq++
				seen[projected.ID] = prev
				order = append(order, prev)
			}
			if !seenInSource[pos][projected.ID] {
				seenInSource[pos][projected.ID] = true
				prev.score += 1.0 / float64(60+rank+1)
			}
		}
	}

	if uk.merge == "rrf" {
		sort.SliceStable(order, func(i, j int) bool {
			if order[i].score != order[j].score {
				return order[i].score > order[j].score
			}
			return order[i].firstSeen < order[j].firstSeen
		})
	}

	merged := make([]Passage, len(order))
	for i, entry := range order {
		merged[i] = entry.passage
	}

	if uk.rerank == nil {
		if len(merged) > limit {
			merged = merged[:limit]
		}
		return merged, nil
	}
	if len(merged) == 0 {
		return []Passage{}, nil
	}

	reranked, rErr := uk.rerank(ctx, query, clonePassages(merged), who)
	if rErr != nil {
		if ctx.Err() != nil {
			return nil, &AppError{Code: ErrAborted}
		}
		if appErr, ok := AsAppError(rErr); ok {
			return nil, appErr
		}
		return nil, &AppError{Code: ErrRuntimeFailed, Detail: "Reranker failed"}
	}
	if err := checkContextAborted(ctx); err != nil {
		return nil, err
	}

	byID := make(map[string]Passage, len(merged))
	for _, p := range merged {
		byID[p.ID] = p
	}
	seenOut := make(map[string]bool, len(reranked))
	validated := make([]Passage, 0, min(len(reranked), limit))
	for _, item := range reranked {
		if !validText(item.ID) || !utf8.ValidString(item.Revision) || !validText(item.Text) {
			return nil, &AppError{Code: ErrInvalidOutput}
		}
		expected, exists := byID[item.ID]
		if !exists || seenOut[item.ID] || item.Revision != expected.Revision || item.Text != expected.Text {
			return nil, &AppError{Code: ErrInvalidOutput}
		}
		if item.Metadata != nil {
			metaCopy, mErr := clonePassageMetadata(item.Metadata)
			if mErr != nil || !samePassageMetadata(metaCopy, expected.Metadata) {
				return nil, &AppError{Code: ErrInvalidOutput}
			}
		}
		seenOut[item.ID] = true
		validated = append(validated, clonePassage(expected))
		if len(validated) == limit {
			break
		}
	}
	return validated, nil
}

func (uk *UnifiedKnowledge) citationID(rawID, ref string) string {
	if ref != "" {
		return "federated:" + ref + ":" + rawID
	}
	if uk.hasNamed && strings.HasPrefix(rawID, "federated:") {
		return "federated::" + rawID
	}
	return rawID
}

func classifyUnifiedSourceError(err error, callerAborted bool) (degradable bool, code string) {
	if callerAborted {
		return false, ErrAborted
	}
	if appErr, ok := AsAppError(err); ok {
		if failClosedSourceErrors[appErr.Code] {
			return false, appErr.Code
		}
		return degradableSourceErrors[appErr.Code], appErr.Code
	}
	return true, ErrRuntimeFailed
}

// ScopedKnowledgeConfig configures a pluggable tenant- and product/scope-bound
// Knowledge adapter (for example wrapping Qdrant, LanceDB, or custom HTTP RAG).
type ScopedKnowledgeConfig struct {
	Tenant       string
	ProductID    string
	Scope        string
	Authorize    func(ctx context.Context, who Principal) (bool, error)
	SearchFn     func(ctx context.Context, query string, who Principal, limit int) ([]Passage, error)
	ReloadFn     func(ctx context.Context, ids []string, who Principal) ([]Passage, error)
	AllowPassage func(ctx context.Context, who Principal, p Passage) (bool, error)
}

type scopedKnowledge struct {
	tenant       string
	productID    string
	scope        string
	bindingID    string
	authorize    func(ctx context.Context, who Principal) (bool, error)
	searchFn     func(ctx context.Context, query string, who Principal, limit int) ([]Passage, error)
	allowPassage func(ctx context.Context, who Principal, p Passage) (bool, error)
}

type scopedReloadableKnowledge struct {
	*scopedKnowledge
	reloadFn func(ctx context.Context, ids []string, who Principal) ([]Passage, error)
}

// NewScopedKnowledge constructs a fail-closed Knowledge adapter enforcing
// tenant/product scope, Authorize before SearchFn, passage validation,
// defensive Metadata cloning, and deterministic BindingID + RevalidateHistory.
func NewScopedKnowledge(cfg ScopedKnowledgeConfig) (Knowledge, error) {
	if !validText(cfg.Tenant) {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "tenant required"}
	}
	if cfg.ProductID != "" && !validText(cfg.ProductID) {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "invalid productId"}
	}
	if cfg.Scope != "" && !validText(cfg.Scope) {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "invalid scope"}
	}
	if cfg.Authorize == nil || cfg.SearchFn == nil {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "authorize and searchFn required"}
	}
	base := &scopedKnowledge{
		tenant:       cfg.Tenant,
		productID:    cfg.ProductID,
		scope:        cfg.Scope,
		bindingID:    durableHash([]any{"scoped-knowledge-v1", cfg.Tenant, cfg.ProductID, cfg.Scope}),
		authorize:    cfg.Authorize,
		searchFn:     cfg.SearchFn,
		allowPassage: cfg.AllowPassage,
	}
	if cfg.ReloadFn != nil {
		return &scopedReloadableKnowledge{
			scopedKnowledge: base,
			reloadFn:        cfg.ReloadFn,
		}, nil
	}
	return base, nil
}

func (sk *scopedKnowledge) RevalidateHistory() bool { return true }
func (sk *scopedKnowledge) BindingID() string       { return sk.bindingID }

func (sk *scopedKnowledge) checkAuthorized(ctx context.Context, principal Principal) (Principal, error) {
	if err := checkContextAborted(ctx); err != nil {
		return Principal{}, err
	}
	who, err := ValidatePrincipal(principal)
	if err != nil {
		return Principal{}, err
	}
	if who.Tenant != sk.tenant {
		return Principal{}, &AppError{Code: ErrDenied}
	}
	allowed, err := sk.authorize(ctx, who)
	if err != nil {
		if ctx.Err() != nil {
			return Principal{}, &AppError{Code: ErrAborted}
		}
		if appErr, ok := AsAppError(err); ok {
			return Principal{}, appErr
		}
		return Principal{}, &AppError{Code: ErrDenied}
	}
	if !allowed {
		return Principal{}, &AppError{Code: ErrDenied}
	}
	if err := checkContextAborted(ctx); err != nil {
		return Principal{}, err
	}
	return who, nil
}

func (sk *scopedKnowledge) Search(ctx context.Context, query string, principal Principal, limit int) ([]Passage, error) {
	if err := checkContextAborted(ctx); err != nil {
		return nil, err
	}
	if !validText(query) {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "Expected searchable query"}
	}
	if limit == 0 {
		limit = defaultKnowledgeLimit
	}
	if limit < 1 || limit > maxKnowledgeLimit {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "Expected limit of 1-50"}
	}
	who, err := sk.checkAuthorized(ctx, principal)
	if err != nil {
		return nil, err
	}
	raw, err := sk.searchFn(ctx, query, who, limit)
	if err != nil {
		if ctx.Err() != nil {
			return nil, &AppError{Code: ErrAborted}
		}
		if appErr, ok := AsAppError(err); ok {
			return nil, appErr
		}
		return nil, &AppError{Code: ErrRuntimeFailed, Detail: "scoped search failed"}
	}
	if err := checkContextAborted(ctx); err != nil {
		return nil, err
	}
	return sk.validatePassages(ctx, who, raw, limit)
}

func (sk *scopedReloadableKnowledge) Reload(ctx context.Context, ids []string, principal Principal) ([]Passage, error) {
	if err := checkContextAborted(ctx); err != nil {
		return nil, err
	}
	if len(ids) > maxKnowledgeLimit {
		return nil, &AppError{Code: ErrInvalidInput}
	}
	for _, id := range ids {
		if !validText(id) {
			return nil, &AppError{Code: ErrInvalidInput}
		}
	}
	who, err := sk.checkAuthorized(ctx, principal)
	if err != nil {
		return nil, err
	}
	raw, err := sk.reloadFn(ctx, append([]string(nil), ids...), who)
	if err != nil {
		if ctx.Err() != nil {
			return nil, &AppError{Code: ErrAborted}
		}
		if appErr, ok := AsAppError(err); ok {
			return nil, appErr
		}
		return nil, &AppError{Code: ErrRuntimeFailed, Detail: "scoped reload failed"}
	}
	if err := checkContextAborted(ctx); err != nil {
		return nil, err
	}
	return sk.validatePassages(ctx, who, raw, maxKnowledgeLimit)
}

func (sk *scopedKnowledge) validatePassages(ctx context.Context, who Principal, raw []Passage, limit int) ([]Passage, error) {
	out := make([]Passage, 0, min(len(raw), limit))
	for _, item := range raw {
		p, err := projectUnifiedPassage(item, item.ID)
		if err != nil {
			return nil, err
		}
		if p.Metadata != nil {
			if tVal, hasTenant := p.Metadata["tenant"]; hasTenant {
				if ts, ok := tVal.(string); !ok || ts != sk.tenant {
					return nil, &AppError{Code: ErrInvalidOutput, Detail: "tenant metadata mismatch"}
				}
			}
			if sk.productID != "" {
				if pVal, hasProd := p.Metadata["productId"]; hasProd {
					if ps, ok := pVal.(string); !ok || ps != sk.productID {
						return nil, &AppError{Code: ErrInvalidOutput, Detail: "productId metadata mismatch"}
					}
				}
				if pVal, hasProd := p.Metadata["product_id"]; hasProd {
					if ps, ok := pVal.(string); !ok || ps != sk.productID {
						return nil, &AppError{Code: ErrInvalidOutput, Detail: "product_id metadata mismatch"}
					}
				}
			}
		}
		if sk.allowPassage != nil {
			ok, aErr := sk.allowPassage(ctx, who, clonePassage(p))
			if aErr != nil {
				if ctx.Err() != nil {
					return nil, &AppError{Code: ErrAborted}
				}
				if appErr, isApp := AsAppError(aErr); isApp {
					return nil, appErr
				}
				return nil, &AppError{Code: ErrDenied}
			}
			if !ok {
				continue
			}
		}
		out = append(out, p)
		if len(out) == limit {
			break
		}
	}
	return out, nil
}

func projectUnifiedPassage(item Passage, id string) (Passage, error) {
	if !validText(id) || !validText(item.ID) || !validText(item.Text) ||
		!utf8.ValidString(item.Revision) || strings.ContainsRune(item.Revision, 0) {
		return Passage{}, &AppError{Code: ErrInvalidOutput}
	}
	meta, err := clonePassageMetadata(item.Metadata)
	if err != nil {
		return Passage{}, err
	}
	return Passage{
		ID:       id,
		Revision: item.Revision,
		Text:     item.Text,
		Metadata: meta,
	}, nil
}

func clonePassage(p Passage) Passage {
	meta, err := clonePassageMetadata(p.Metadata)
	if err != nil {
		meta = nil
	}
	return Passage{
		ID:       p.ID,
		Revision: p.Revision,
		Text:     p.Text,
		Metadata: meta,
	}
}

func clonePassages(in []Passage) []Passage {
	out := make([]Passage, len(in))
	for i, p := range in {
		out[i] = clonePassage(p)
	}
	return out
}

func clonePassageMetadata(in map[string]any) (map[string]any, error) {
	if in == nil {
		return nil, nil
	}
	out := make(map[string]any, len(in))
	for k, v := range in {
		if forbiddenMetadataKeys[k] || !validText(k) {
			return nil, &AppError{Code: ErrInvalidOutput}
		}
		sv, ok := validateScalarMetadataValue(v)
		if !ok {
			return nil, &AppError{Code: ErrInvalidOutput}
		}
		out[k] = sv
	}
	return out, nil
}

func validateScalarMetadataValue(v any) (any, bool) {
	switch x := v.(type) {
	case string:
		if !utf8.ValidString(x) || strings.ContainsRune(x, 0) {
			return nil, false
		}
		return x, true
	case bool:
		return x, true
	case int, int8, int16, int32, int64, uint, uint8, uint16, uint32, uint64:
		return x, true
	case float32:
		f := float64(x)
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return nil, false
		}
		return x, true
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return nil, false
		}
		return x, true
	case json.Number:
		if i, err := x.Int64(); err == nil {
			return i, true
		}
		if f, err := x.Float64(); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
			return f, true
		}
		return nil, false
	default:
		return nil, false
	}
}

func samePassageMetadata(a, b map[string]any) bool {
	if len(a) == 0 && len(b) == 0 {
		return (a == nil) == (b == nil)
	}
	if len(a) != len(b) {
		return false
	}
	for k, va := range a {
		vb, ok := b[k]
		if !ok {
			return false
		}
		if !metadataValuesEqual(va, vb) {
			return false
		}
	}
	return true
}

func metadataValuesEqual(a, b any) bool {
	if a == b {
		return true
	}
	return reflect.DeepEqual(a, b)
}
