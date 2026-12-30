// Package dshapp calls the DSH App SDK HTTP gateway. A Client may be shared by
// concurrent requests belonging to the same authenticated session.
package dshapp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

type Client struct {
	baseURL   string
	session   string
	http      *http.Client
	lastReqID *atomic.Pointer[string]
	cards     bool
}

type Usage struct {
	InputTokens     int64  `json:"inputTokens"`
	OutputTokens    int64  `json:"outputTokens"`
	TotalTokens     int64  `json:"totalTokens"`
	CacheReadTokens *int64 `json:"cacheReadTokens"`
}

// TokenUsage is an alias for Usage used in streaming AgentEvents.
type TokenUsage = Usage

type RunResult struct {
	Text          string   `json:"text"`
	Receipts      []string `json:"receipts"`
	ExecutedTools []string `json:"executedTools"`
	ModelCalls    int      `json:"modelCalls"`
	Usage         *Usage   `json:"usage"`
}

type Citation struct {
	ID       string `json:"id"`
	Revision string `json:"revision"`
}

type Passage struct {
	ID       string         `json:"id"`
	Revision string         `json:"revision"`
	Text     string         `json:"text"`
	Metadata map[string]any `json:"metadata,omitempty"`
}

type Answer struct {
	Answer    string     `json:"answer"`
	Citations []Citation `json:"citations"`
}

// ProgressFunc receives only "processing" and "heartbeat", synchronously.
type ProgressFunc func(status string)

// APIError carries a safe code and the actual HTTP status. Status is zero if no
// response was received, and may be 200 for a terminal stream error.
type APIError struct {
	Status    int
	Code      string
	RequestID string
	// Completed holds the committed prefix reported by a REVISION_CONFLICT
	// response when SyncRequest.ReportPartial is true. It is nil for preflight
	// conflicts and other errors, and non-nil (possibly empty) for write-race
	// conflicts where Changes[len(Completed)] conflicted.
	Completed []SyncResult
}

func (e *APIError) Error() string {
	return fmt.Sprintf("dshapp HTTP %d %s", e.Status, e.Code)
}

var bearer = regexp.MustCompile(`^[a-zA-Z0-9._~+/-]+=*$`)
var toolName = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_]{0,63}$`)
var codeName = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,63}$`)
var requestIDPattern = regexp.MustCompile(`^[a-zA-Z0-9._:/-]{1,128}$`)

type requestIDKey struct{}
type responseRequestIDKey struct{}

// WithRequestID returns a derived context that sends id in the X-Request-Id
// header on gateway requests. Identifiers must match ^[a-zA-Z0-9._:/-]{1,128}$;
// invalid values are rejected locally with INVALID_INPUT.
func WithRequestID(ctx context.Context, id string) context.Context {
	if ctx == nil {
		return nil
	}
	return context.WithValue(ctx, requestIDKey{}, id)
}

// WithResponseRequestID returns a derived context that stores the response's
// X-Request-Id header into *dst (safe for concurrent requests sharing a Client).
func WithResponseRequestID(ctx context.Context, dst *string) context.Context {
	if ctx == nil || dst == nil {
		return ctx
	}
	return context.WithValue(ctx, responseRequestIDKey{}, dst)
}

// New accepts an HTTPS base URL, or plain HTTP on a loopback host for local use.
// The session is the raw bearer token, without the "Bearer " prefix.
// The public demo session is restricted to loopback even over HTTPS.
func New(baseURL, session string) (*Client, error) {
	u, err := url.Parse(baseURL)
	if err != nil || u.Hostname() == "" || u.User != nil || strings.ContainsAny(baseURL, "?#") ||
		(u.Scheme != "https" && (u.Scheme != "http" || !loopback(u.Hostname()))) {
		return nil, errors.New("dshapp requires HTTPS or loopback HTTP without credentials, query or fragment")
	}
	if !bearer.MatchString(session) {
		return nil, errors.New("dshapp requires a valid bearer session")
	}
	if (session == "demo-session" || session == "demo-editor") && !loopback(u.Hostname()) {
		return nil, errors.New("dshapp demo credentials require a loopback host")
	}
	return &Client{
		baseURL: strings.TrimRight(u.String(), "/"),
		session: session,
		http: &http.Client{
			Timeout:       90 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		lastReqID: new(atomic.Pointer[string]),
	}, nil
}

func loopback(host string) bool {
	return strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback()
}

func (c Client) String() string   { return "dshapp.Client" }
func (c Client) GoString() string { return c.String() }

// WithCards returns a shallow copy that requests authorized business cards.
// The copy shares LastRequestID state with the original client.
func (c *Client) WithCards() *Client {
	if c == nil {
		return nil
	}
	derived := *c
	derived.cards = true
	return &derived
}

// LastRequestID returns the X-Request-Id header from the most recent HTTP
// response received by this client, or empty if none was received. Safe for
// concurrent use; for per-request isolation across concurrent callers sharing
// one Client, use WithResponseRequestID or inspect APIError.RequestID.
func (c *Client) LastRequestID() string {
	if c == nil || c.lastReqID == nil {
		return ""
	}
	if p := c.lastReqID.Load(); p != nil {
		return *p
	}
	return ""
}

func (c *Client) recordRequestID(ctx context.Context, id string) {
	if c != nil && c.lastReqID != nil {
		c.lastReqID.Store(&id)
	}
	if dst, ok := ctx.Value(responseRequestIDKey{}).(*string); ok && dst != nil {
		*dst = id
	}
}

func clearResponseRequestID(ctx context.Context) {
	if ctx == nil {
		return
	}
	if dst, ok := ctx.Value(responseRequestIDKey{}).(*string); ok && dst != nil {
		*dst = ""
	}
}

func applyRequestID(ctx context.Context, req *http.Request) error {
	if id, ok := ctx.Value(requestIDKey{}).(string); ok {
		if !requestIDPattern.MatchString(id) {
			return &APIError{Code: "INVALID_INPUT"}
		}
		req.Header.Set("X-Request-Id", id)
	}
	return nil
}

func responseRequestID(res *http.Response) string {
	if res == nil {
		return ""
	}
	id := res.Header.Get("X-Request-Id")
	if !requestIDPattern.MatchString(id) {
		return ""
	}
	return id
}

// Healthz checks the gateway liveness probe at GET /healthz.
// Returns nil on HTTP 200 {"status":"ok"}, or *APIError (e.g. 503 UNHEALTHY).
func (c *Client) Healthz(ctx context.Context) error {
	return c.probe(ctx, "/healthz", "ok", "unhealthy", "UNHEALTHY")
}

// Readyz checks the gateway readiness probe at GET /readyz.
// Returns nil on HTTP 200 {"status":"ready"}, or *APIError (e.g. 503 NOT_READY).
func (c *Client) Readyz(ctx context.Context) error {
	return c.probe(ctx, "/readyz", "ready", "not_ready", "NOT_READY")
}

func (c *Client) probe(ctx context.Context, path, okStatus, badStatus, badCode string) error {
	if c == nil || c.http == nil || ctx == nil {
		return &APIError{Code: "INVALID_INPUT"}
	}
	clearResponseRequestID(ctx)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+path, nil)
	if err != nil {
		return &APIError{Code: "INVALID_INPUT"}
	}
	req.Header.Set("Accept", "application/json")
	if err := applyRequestID(ctx, req); err != nil {
		return err
	}
	res, err := c.http.Do(req)
	if err != nil {
		return transportError(ctx, 0, "", err)
	}
	defer res.Body.Close()
	reqID := responseRequestID(res)
	c.recordRequestID(ctx, reqID)
	status := res.StatusCode
	invalid := &APIError{Status: status, Code: "INVALID_RESPONSE", RequestID: reqID}
	if status >= 300 && status < 400 {
		return &APIError{Status: status, Code: "REDIRECT_REFUSED", RequestID: reqID}
	}
	if res.ContentLength > maxResponse {
		return &APIError{Status: status, Code: "RESPONSE_TOO_LARGE", RequestID: reqID}
	}
	contentType, _, err := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if err != nil || contentType != "application/json" {
		return invalid
	}
	reader := &io.LimitedReader{R: res.Body, N: maxResponse + 1}
	data, err := io.ReadAll(reader)
	if err != nil {
		return transportError(ctx, status, reqID, err)
	}
	if reader.N == 0 {
		return &APIError{Status: status, Code: "RESPONSE_TOO_LARGE", RequestID: reqID}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if !utf8.Valid(data) {
		return invalid
	}
	var body struct {
		Status string `json:"status"`
	}
	switch status {
	case http.StatusOK:
		if json.Unmarshal(data, &body) != nil || body.Status != okStatus {
			return invalid
		}
		return nil
	case http.StatusServiceUnavailable:
		if json.Unmarshal(data, &body) == nil && body.Status == badStatus {
			return &APIError{Status: status, Code: badCode, RequestID: reqID}
		}
		return apiError(status, reqID, data)
	default:
		return apiError(status, reqID, data)
	}
}

// Metrics scrapes the gateway Prometheus exposition endpoint at GET /metrics.
// Pass an empty bearerToken when the endpoint is open, or the raw bearer token
// without the "Bearer " prefix when metricsToken is configured on the gateway.
func (c *Client) Metrics(ctx context.Context, bearerToken string) (string, error) {
	if c == nil || c.http == nil || ctx == nil {
		return "", &APIError{Code: "INVALID_INPUT"}
	}
	if bearerToken != "" && !bearer.MatchString(bearerToken) {
		return "", &APIError{Code: "INVALID_INPUT"}
	}
	clearResponseRequestID(ctx)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/metrics", nil)
	if err != nil {
		return "", &APIError{Code: "INVALID_INPUT"}
	}
	req.Header.Set("Accept", "text/plain; version=0.0.4; charset=utf-8, text/plain")
	if bearerToken != "" {
		req.Header.Set("Authorization", "Bearer "+bearerToken)
	}
	if err := applyRequestID(ctx, req); err != nil {
		return "", err
	}
	res, err := c.http.Do(req)
	if err != nil {
		return "", transportError(ctx, 0, "", err)
	}
	defer res.Body.Close()
	reqID := responseRequestID(res)
	c.recordRequestID(ctx, reqID)
	status := res.StatusCode
	invalid := &APIError{Status: status, Code: "INVALID_RESPONSE", RequestID: reqID}
	if status >= 300 && status < 400 {
		return "", &APIError{Status: status, Code: "REDIRECT_REFUSED", RequestID: reqID}
	}
	if res.ContentLength > maxResponse {
		return "", &APIError{Status: status, Code: "RESPONSE_TOO_LARGE", RequestID: reqID}
	}
	contentType, _, err := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if err != nil {
		return "", invalid
	}
	reader := &io.LimitedReader{R: res.Body, N: maxResponse + 1}
	data, err := io.ReadAll(reader)
	if err != nil {
		return "", transportError(ctx, status, reqID, err)
	}
	if reader.N == 0 {
		return "", &APIError{Status: status, Code: "RESPONSE_TOO_LARGE", RequestID: reqID}
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if status == http.StatusOK {
		if contentType != "text/plain" || !utf8.Valid(data) {
			return "", invalid
		}
		return string(data), nil
	}
	if contentType == "application/json" {
		return "", apiError(status, reqID, data)
	}
	return "", invalid
}

// Run executes the configured agent. An optional callback requests progress events.
func (c *Client) Run(ctx context.Context, input string, progress ...ProgressFunc) (RunResult, error) {
	return call[RunResult](ctx, c, "/v1/run", map[string]string{"input": input}, progress)
}

// Chat sends one turn to the authenticated user's thread.
func (c *Client) Chat(ctx context.Context, thread, input string, progress ...ProgressFunc) (RunResult, error) {
	return call[RunResult](ctx, c, "/v1/chat", map[string]string{"thread": thread, "input": input}, progress)
}

// Team asks the configured supervisor to coordinate its specialists.
func (c *Client) Team(ctx context.Context, input string, progress ...ProgressFunc) (RunResult, error) {
	return call[RunResult](ctx, c, "/v1/team", map[string]string{"input": input}, progress)
}

// Search retrieves visible passages. Pass zero to use the server's default limit.
func (c *Client) Search(ctx context.Context, query string, limit int, progress ...ProgressFunc) ([]Passage, error) {
	if limit < 0 || limit > 50 {
		return nil, &APIError{Code: "INVALID_INPUT"}
	}
	body := map[string]any{"query": query}
	if limit > 0 {
		body["limit"] = limit
	}
	return call[[]Passage](ctx, c, "/v1/search", body, progress)
}

// Ask returns a final answer and its gateway-verified source references.
func (c *Client) Ask(ctx context.Context, query, question string, progress ...ProgressFunc) (Answer, error) {
	return call[Answer](ctx, c, "/v1/ask", map[string]string{"query": query, "question": question}, progress)
}

// AskQuestion uses question as both the search query and the question.
func (c *Client) AskQuestion(ctx context.Context, question string, progress ...ProgressFunc) (Answer, error) {
	return c.Ask(ctx, question, question, progress...)
}

const maxResponse = 4 << 20

func call[T any](ctx context.Context, c *Client, path string, body any, progress []ProgressFunc) (T, error) {
	var zero T
	if len(progress) > 1 || (len(progress) == 1 && progress[0] == nil) {
		return zero, &APIError{Code: "INVALID_INPUT"}
	}
	var stream streamReader
	if len(progress) == 1 {
		stream = func(reader *io.LimitedReader, id string) ([]byte, error) {
			return readEvents(ctx, reader, id, progress[0])
		}
	}
	return post(ctx, c, path, body, stream, func(data []byte, result *T) bool {
		return json.Unmarshal(data, result) == nil && valid(*result)
	})
}

type streamReader func(*io.LimitedReader, string) ([]byte, error)

// Both gateway protocols share transport limits, cancellation and request IDs.
func post[T any](ctx context.Context, c *Client, path string, body any, stream streamReader, decode func([]byte, *T) bool) (T, error) {
	var zero, result T
	if c == nil || c.http == nil {
		return zero, &APIError{Code: "INVALID_INPUT"}
	}
	data, err := json.Marshal(body)
	if err != nil || ctx == nil {
		return zero, &APIError{Code: "INVALID_INPUT"}
	}
	clearResponseRequestID(ctx)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, bytes.NewReader(data))
	if err != nil {
		return zero, &APIError{Code: "INVALID_INPUT"}
	}
	// Do not make a potentially side-effecting request replayable.
	req.GetBody = nil
	req.Header.Set("Authorization", "Bearer "+c.session)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if c.cards && (path == "/v1/app" || path == conversationsPath) {
		req.Header.Set("X-DSH-App-Cards", "1")
	}
	if stream != nil {
		req.Header.Set("Accept", "text/event-stream")
	}
	if err := applyRequestID(ctx, req); err != nil {
		return zero, err
	}
	res, err := c.http.Do(req)
	if err != nil {
		return zero, transportError(ctx, 0, "", err)
	}
	defer res.Body.Close()
	reqID := responseRequestID(res)
	c.recordRequestID(ctx, reqID)
	status := res.StatusCode
	invalid := &APIError{Status: status, Code: "INVALID_RESPONSE", RequestID: reqID}
	if status >= 300 && status < 400 {
		return zero, &APIError{Status: status, Code: "REDIRECT_REFUSED", RequestID: reqID}
	}
	if res.ContentLength > maxResponse {
		return zero, &APIError{Status: status, Code: "RESPONSE_TOO_LARGE", RequestID: reqID}
	}
	contentType, _, err := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if err != nil {
		return zero, invalid
	}
	reader := &io.LimitedReader{R: res.Body, N: maxResponse + 1}
	switch {
	case status == 200 && contentType == "text/event-stream" && stream != nil:
		data, err = stream(reader, reqID)
		if err != nil {
			return zero, err
		}
	case contentType == "application/json":
		data, err = io.ReadAll(reader)
		if err != nil {
			return zero, transportError(ctx, status, reqID, err)
		}
		if reader.N == 0 {
			return zero, &APIError{Status: status, Code: "RESPONSE_TOO_LARGE", RequestID: reqID}
		}
		if status != 200 {
			if path == "/v1/app" || path == conversationsPath || path == inboxPath || path == tasksPath || path == modelCostsPath {
				return zero, appFailure(status, reqID, data)
			}
			return zero, apiError(status, reqID, data)
		}
		if stream != nil {
			return zero, invalid
		}
	default:
		return zero, invalid
	}
	if err := ctx.Err(); err != nil {
		return zero, err
	}
	if !utf8.Valid(data) || !decode(data, &result) {
		return zero, invalid
	}
	return result, nil
}

func transportError(ctx context.Context, status int, requestID string, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return context.DeadlineExceeded
	}
	// Never expose a redirect target, gateway response body or model text.
	return &APIError{Status: status, Code: "TRANSPORT_ERROR", RequestID: requestID}
}

func apiError(status int, requestID string, data []byte) error {
	var payload struct {
		Error struct {
			Code      string          `json:"code"`
			Completed json.RawMessage `json:"completed"`
		} `json:"error"`
	}
	if json.Unmarshal(data, &payload) != nil || !codeName.MatchString(payload.Error.Code) {
		return &APIError{Status: status, Code: "INVALID_RESPONSE", RequestID: requestID}
	}
	api := &APIError{Status: status, Code: payload.Error.Code, RequestID: requestID}
	if api.Code == "REVISION_CONFLICT" && len(payload.Error.Completed) > 0 && string(payload.Error.Completed) != "null" {
		completed, ok := parseSyncResults(payload.Error.Completed)
		if !ok {
			return &APIError{Status: status, Code: "INVALID_RESPONSE", RequestID: requestID}
		}
		api.Completed = completed
	}
	return api
}

func nonempty(s string) bool { return strings.TrimSpace(s) != "" }

func valid(value any) bool {
	switch v := value.(type) {
	case syncResponse:
		return v.DryRun != nil && v.Created != nil && v.Updated != nil && v.Unchanged != nil && v.Removed != nil && v.Results != nil
	case RunResult:
		if !nonempty(v.Text) || v.ModelCalls < 1 || v.Receipts == nil || v.ExecutedTools == nil {
			return false
		}
		for _, tools := range [][]string{v.Receipts, v.ExecutedTools} {
			for _, name := range tools {
				if !toolName.MatchString(name) {
					return false
				}
			}
		}
		if u := v.Usage; u != nil {
			return u.InputTokens >= 0 && u.OutputTokens >= 0 && u.TotalTokens >= 0 && u.TotalTokens == u.InputTokens+u.OutputTokens &&
				(u.CacheReadTokens == nil || (*u.CacheReadTokens >= 0 && *u.CacheReadTokens <= u.InputTokens))
		}
	case Answer:
		if !nonempty(v.Answer) || len(v.Citations) == 0 {
			return false
		}
		for _, ref := range v.Citations {
			if !nonempty(ref.ID) || !nonempty(ref.Revision) {
				return false
			}
		}
	case []Passage:
		if v == nil {
			return false
		}
		for _, p := range v {
			if !nonempty(p.ID) || !nonempty(p.Revision) || !nonempty(p.Text) {
				return false
			}
		}
	default:
		return false
	}
	return true
}
