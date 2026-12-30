package dshapp

import (
	"context"
	"fmt"
	"slices"
	"sync"
	"time"
)

// FailoverCandidate configures one ordered model candidate for FailoverModel.
type FailoverCandidate struct {
	Provider   string
	ModelName  string
	Model      Model
	CircuitKey string
}

// FailoverOptions configures per-attempt timeout and circuit breaker behavior.
type FailoverOptions struct {
	AttemptTimeout   time.Duration
	CircuitCooldown  time.Duration
	FailureThreshold int
}

type circuitState struct {
	failures  int
	openUntil time.Time
}

// FailoverModel wraps ordered Model candidates with per-attempt timeouts and
// a thread-safe circuit breaker. It implements both Model and StreamingModel.
type FailoverModel struct {
	candidates []FailoverCandidate
	opts       FailoverOptions
	mu         sync.Mutex
	circuits   map[string]*circuitState
}

// NewFailoverModel validates candidates and options and returns a reusable FailoverModel.
func NewFailoverModel(candidates []FailoverCandidate, opts FailoverOptions) (*FailoverModel, error) {
	if len(candidates) == 0 {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "failover requires at least one candidate"}
	}
	if opts.AttemptTimeout < 0 || opts.CircuitCooldown < 0 || opts.FailureThreshold < 0 {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "failover options must be non-negative"}
	}
	cleaned := make([]FailoverCandidate, len(candidates))
	for i, c := range candidates {
		if c.Model == nil {
			return nil, &AppError{Code: ErrInvalidInput, Detail: "failover candidate model required"}
		}
		if vm, ok := c.Model.(validatableModel); ok {
			if err := vm.validateModel(); err != nil {
				return nil, err
			}
		}
		if c.CircuitKey == "" {
			if c.Provider != "" || c.ModelName != "" {
				c.CircuitKey = c.Provider + ":" + c.ModelName
			} else {
				c.CircuitKey = fmt.Sprintf("candidate:%d", i)
			}
		}
		cleaned[i] = c
	}
	if opts.FailureThreshold == 0 {
		opts.FailureThreshold = 1
	}
	return &FailoverModel{
		candidates: cleaned,
		opts:       opts,
		circuits:   make(map[string]*circuitState, len(cleaned)),
	}, nil
}

func (f *FailoverModel) String() string   { return "dshapp.FailoverModel" }
func (f *FailoverModel) GoString() string { return f.String() }

func (f *FailoverModel) validateModel() error {
	if f == nil || len(f.candidates) == 0 {
		return &AppError{Code: ErrInvalidInput, Detail: "nil failover model"}
	}
	return nil
}

func (f *FailoverModel) isOpen(key string, now time.Time) bool {
	if f.opts.CircuitCooldown <= 0 {
		return false
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	st := f.circuits[key]
	if st == nil || st.openUntil.IsZero() {
		return false
	}
	if !now.Before(st.openUntil) {
		// Cooldown elapsed: allow half-open probe.
		st.openUntil = time.Time{}
		return false
	}
	return true
}

func (f *FailoverModel) recordSuccess(key string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if st := f.circuits[key]; st != nil {
		st.failures = 0
		st.openUntil = time.Time{}
	}
}

func (f *FailoverModel) recordFailure(key string, now time.Time) {
	if f.opts.CircuitCooldown <= 0 {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	st := f.circuits[key]
	if st == nil {
		st = &circuitState{}
		f.circuits[key] = st
	}
	st.failures++
	if st.failures >= f.opts.FailureThreshold {
		st.openUntil = now.Add(f.opts.CircuitCooldown)
		st.failures = 0
	}
}

// Generate attempts candidates in order until one succeeds or all fail/open.
func (f *FailoverModel) Generate(ctx context.Context, req ModelRequest) (ModelResponse, error) {
	return f.execute(ctx, req, nil)
}

// GenerateStream attempts candidates in order, using StreamingModel when supported.
// Failover occurs if a candidate fails before emitting any stream delta.
func (f *FailoverModel) GenerateStream(ctx context.Context, req ModelRequest, onDelta func(string)) (ModelResponse, error) {
	return f.execute(ctx, req, onDelta)
}

func (f *FailoverModel) execute(ctx context.Context, req ModelRequest, onDelta func(string)) (ModelResponse, error) {
	if f == nil {
		return ModelResponse{}, &AppError{Code: ErrInvalidInput, Detail: "nil failover model"}
	}
	if err := checkContextAborted(ctx); err != nil {
		return ModelResponse{}, err
	}

	var lastErr error
	for _, cand := range f.candidates {
		if err := ctx.Err(); err != nil {
			return ModelResponse{}, &AppError{Code: ErrAborted}
		}
		if f.isOpen(cand.CircuitKey, time.Now()) {
			continue
		}

		attemptCtx := ctx
		var cancel context.CancelFunc
		if f.opts.AttemptTimeout > 0 {
			attemptCtx, cancel = context.WithTimeout(ctx, f.opts.AttemptTimeout)
		}

		emitted := false
		var resp ModelResponse
		var err error
		if onDelta != nil {
			if sm, ok := cand.Model.(StreamingModel); ok {
				resp, err = sm.GenerateStream(attemptCtx, cloneModelRequest(req), func(delta string) {
					if delta != "" {
						emitted = true
						onDelta(delta)
					}
				})
			} else {
				resp, err = cand.Model.Generate(attemptCtx, cloneModelRequest(req))
				if err == nil && resp.Text != "" {
					emitted = true
					onDelta(resp.Text)
				}
			}
		} else {
			resp, err = cand.Model.Generate(attemptCtx, cloneModelRequest(req))
		}
		if cancel != nil {
			cancel()
		}

		if err == nil {
			f.recordSuccess(cand.CircuitKey)
			if cand.Provider != "" {
				resp.Provider = cand.Provider
			}
			if cand.ModelName != "" {
				resp.ModelName = cand.ModelName
			}
			return resp, nil
		}

		// Parent cancellation aborts immediately without failing over.
		if ctx.Err() != nil {
			return ModelResponse{}, &AppError{Code: ErrAborted}
		}

		f.recordFailure(cand.CircuitKey, time.Now())
		if appErr, ok := AsAppError(err); ok {
			lastErr = appErr
		} else {
			lastErr = &AppError{Code: ErrModelUnavailable}
		}
		if emitted {
			// Cannot safely concatenate another model's stream after deltas were emitted.
			return ModelResponse{}, lastErr
		}
	}

	if lastErr != nil {
		return ModelResponse{}, lastErr
	}
	return ModelResponse{}, &AppError{Code: ErrModelUnavailable, Detail: "all model candidates unavailable"}
}

func cloneModelRequest(req ModelRequest) ModelRequest {
	cp := req
	cp.Messages = slices.Clone(req.Messages)
	cp.Tools = slices.Clone(req.Tools)
	return cp
}
