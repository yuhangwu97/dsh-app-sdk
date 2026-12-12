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
	"time"
	"unicode/utf8"
)

type Client struct {
	baseURL string
	session string
	http    *http.Client
}

type Usage struct {
	InputTokens     int64  `json:"inputTokens"`
	OutputTokens    int64  `json:"outputTokens"`
	TotalTokens     int64  `json:"totalTokens"`
	CacheReadTokens *int64 `json:"cacheReadTokens"`
}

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
	ID       string `json:"id"`
	Revision string `json:"revision"`
	Text     string `json:"text"`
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
	Status int
	Code   string
}

func (e *APIError) Error() string {
	return fmt.Sprintf("dshapp HTTP %d %s", e.Status, e.Code)
}

var bearer = regexp.MustCompile(`^[a-zA-Z0-9._~+/-]+=*$`)
var toolName = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_]{0,63}$`)
var codeName = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,63}$`)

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
	}, nil
}

func loopback(host string) bool {
	return strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback()
}

func (c Client) String() string   { return "dshapp.Client" }
func (c Client) GoString() string { return c.String() }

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

const maxResponse = 4 << 20

func call[T any](ctx context.Context, c *Client, path string, body any, progress []ProgressFunc) (T, error) {
	var zero, result T
	if c == nil || c.http == nil || len(progress) > 1 || (len(progress) == 1 && progress[0] == nil) {
		return zero, &APIError{Code: "INVALID_INPUT"}
	}
	data, err := json.Marshal(body)
	if err != nil || ctx == nil {
		return zero, &APIError{Code: "INVALID_INPUT"}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, bytes.NewReader(data))
	if err != nil {
		return zero, &APIError{Code: "INVALID_INPUT"}
	}
	// Do not make a potentially side-effecting request replayable.
	req.GetBody = nil
	req.Header.Set("Authorization", "Bearer "+c.session)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if len(progress) == 1 {
		req.Header.Set("Accept", "text/event-stream")
	}
	res, err := c.http.Do(req)
	if err != nil {
		return zero, transportError(ctx, 0, err)
	}
	defer res.Body.Close()
	status := res.StatusCode
	invalid := &APIError{Status: status, Code: "INVALID_RESPONSE"}
	if status >= 300 && status < 400 {
		return zero, &APIError{Status: status, Code: "REDIRECT_REFUSED"}
	}
	if res.ContentLength > maxResponse {
		return zero, &APIError{Status: status, Code: "RESPONSE_TOO_LARGE"}
	}
	contentType, _, err := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if err != nil {
		return zero, invalid
	}
	reader := &io.LimitedReader{R: res.Body, N: maxResponse + 1}
	switch {
	case status == 200 && contentType == "text/event-stream" && len(progress) == 1:
		data, err = readEvents(ctx, reader, progress[0])
		if err != nil {
			return zero, err
		}
	case contentType == "application/json":
		data, err = io.ReadAll(reader)
		if err != nil {
			return zero, transportError(ctx, status, err)
		}
		if reader.N == 0 {
			return zero, &APIError{Status: status, Code: "RESPONSE_TOO_LARGE"}
		}
		if status != 200 {
			return zero, apiError(status, data)
		}
		if len(progress) != 0 {
			return zero, invalid
		}
	default:
		return zero, invalid
	}
	if err := ctx.Err(); err != nil {
		return zero, err
	}
	if !utf8.Valid(data) || json.Unmarshal(data, &result) != nil || !valid(result) {
		return zero, invalid
	}
	return result, nil
}

func transportError(ctx context.Context, status int, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return context.DeadlineExceeded
	}
	// Never expose a redirect target, gateway response body or model text.
	return &APIError{Status: status, Code: "TRANSPORT_ERROR"}
}

func apiError(status int, data []byte) error {
	var payload struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if json.Unmarshal(data, &payload) != nil || !codeName.MatchString(payload.Error.Code) {
		return &APIError{Status: status, Code: "INVALID_RESPONSE"}
	}
	return &APIError{Status: status, Code: payload.Error.Code}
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
