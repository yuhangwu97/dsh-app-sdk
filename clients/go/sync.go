package dshapp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"unicode/utf8"
)

// KnowledgeChange describes an upsert or removal. Always provide ExpectedRevision
// to edit or remove a document. Tenant, source and readers come from the gateway.
type KnowledgeChange struct {
	Op               string `json:"op"`
	ID               string `json:"id"`
	Markdown         string `json:"markdown,omitempty"`
	ExpectedRevision string `json:"expectedRevision,omitempty"`
}

type SyncRequest struct {
	Changes       []KnowledgeChange `json:"changes"`
	DryRun        bool              `json:"dryRun"`
	ReportPartial bool              `json:"reportPartial,omitempty"`
}

type SyncResult struct {
	ID     string `json:"id"`
	Status string `json:"status"`
	// Empty for removals and uncommitted changes during a dry run.
	Revision string `json:"revision,omitempty"`
}

type SyncReport struct {
	DryRun    bool         `json:"dryRun"`
	Created   int          `json:"created"`
	Updated   int          `json:"updated"`
	Unchanged int          `json:"unchanged"`
	Removed   int          `json:"removed"`
	Results   []SyncResult `json:"results"`
}

// AsSyncConflict reports whether err wraps an APIError with code
// REVISION_CONFLICT and returns it. When SyncRequest.ReportPartial is true,
// api.Completed is nil for a preflight conflict and non-nil (possibly empty)
// for a write-race conflict where Changes[len(api.Completed)] conflicted.
func AsSyncConflict(err error) (*APIError, bool) {
	var api *APIError
	if errors.As(err, &api) && api.Code == "REVISION_CONFLICT" {
		return api, true
	}
	return nil, false
}

type rawSyncResult struct {
	ID       string          `json:"id"`
	Status   string          `json:"status"`
	Revision json.RawMessage `json:"revision"`
}

// Distinguish missing fields from legitimate false and zero values.
type syncResponse struct {
	DryRun    *bool           `json:"dryRun"`
	Created   *int            `json:"created"`
	Updated   *int            `json:"updated"`
	Unchanged *int            `json:"unchanged"`
	Removed   *int            `json:"removed"`
	Results   []rawSyncResult `json:"results"`
}

// Sync sends a single batch. A dry run previews the change without writing.
// Writes are atomic per document. Reconcile interrupted batches before retrying.
func (c *Client) Sync(ctx context.Context, req SyncRequest, progress ...ProgressFunc) (SyncReport, error) {
	if !req.valid() {
		return SyncReport{}, &APIError{Code: "INVALID_INPUT"}
	}
	// Progress callbacks must not change what we check the response against.
	req.Changes = slices.Clone(req.Changes)
	wire, err := call[syncResponse](ctx, c, "/v1/sync", req, progress)
	if err != nil {
		if api, ok := AsSyncConflict(err); ok && api.Completed != nil {
			if !req.validCompleted(api.Completed) {
				return SyncReport{}, &APIError{Status: api.Status, Code: "INVALID_RESPONSE", RequestID: api.RequestID}
			}
		}
		return SyncReport{}, err
	}
	return req.report(wire)
}

func parseSyncResults(raw json.RawMessage) ([]SyncResult, bool) {
	var rows []rawSyncResult
	if json.Unmarshal(raw, &rows) != nil || rows == nil {
		return nil, false
	}
	results := make([]SyncResult, len(rows))
	for i, row := range rows {
		if !syncText(row.ID) {
			return nil, false
		}
		item := SyncResult{ID: row.ID, Status: row.Status}
		switch row.Status {
		case "created", "updated", "unchanged":
			if json.Unmarshal(row.Revision, &item.Revision) != nil || !syncText(item.Revision) {
				return nil, false
			}
		case "removed":
			if row.Revision != nil {
				return nil, false
			}
		default:
			return nil, false
		}
		results[i] = item
	}
	return results, true
}

func (req SyncRequest) validCompleted(completed []SyncResult) bool {
	if !req.ReportPartial || req.DryRun || len(completed) >= len(req.Changes) {
		return false
	}
	for i, item := range completed {
		change := req.Changes[i]
		if item.ID != change.ID || (item.Status == "removed") != (change.Op == "remove") {
			return false
		}
		switch item.Status {
		case "created":
			if change.ExpectedRevision != "" {
				return false
			}
		case "updated":
			if change.ExpectedRevision == "" || item.Revision == change.ExpectedRevision {
				return false
			}
		case "unchanged":
			if change.ExpectedRevision != "" && item.Revision != change.ExpectedRevision {
				return false
			}
		case "removed":
			if item.Revision != "" {
				return false
			}
		default:
			return false
		}
	}
	return true
}

func syncText(s string) bool {
	return utf8.ValidString(s) && nonempty(s) && !strings.ContainsRune(s, 0)
}

func (req SyncRequest) valid() bool {
	if len(req.Changes) < 1 || len(req.Changes) > 100 {
		return false
	}
	seen := make(map[string]bool, len(req.Changes))
	for _, change := range req.Changes {
		if !syncText(change.ID) || seen[change.ID] || (change.ExpectedRevision != "" && !syncText(change.ExpectedRevision)) {
			return false
		}
		seen[change.ID] = true
		switch change.Op {
		case "upsert":
			if !syncText(change.Markdown) {
				return false
			}
		case "remove":
			if change.Markdown != "" || change.ExpectedRevision == "" {
				return false
			}
		default:
			return false
		}
	}
	return true
}

func (req SyncRequest) report(wire syncResponse) (SyncReport, error) {
	invalid := &APIError{Status: http.StatusOK, Code: "INVALID_RESPONSE"}
	if *wire.DryRun != req.DryRun || len(wire.Results) != len(req.Changes) {
		return SyncReport{}, invalid
	}
	report := SyncReport{DryRun: req.DryRun, Results: make([]SyncResult, len(wire.Results))}
	for i, row := range wire.Results {
		change := req.Changes[i]
		if row.ID != change.ID || (row.Status == "removed") != (change.Op == "remove") {
			return SyncReport{}, invalid
		}
		item := SyncResult{ID: row.ID, Status: row.Status}
		if row.Status == "removed" || (req.DryRun && row.Status != "unchanged") {
			if row.Revision != nil {
				return SyncReport{}, invalid
			}
		} else if json.Unmarshal(row.Revision, &item.Revision) != nil || !syncText(item.Revision) {
			return SyncReport{}, invalid
		}
		switch row.Status {
		case "created":
			if change.ExpectedRevision != "" {
				return SyncReport{}, invalid
			}
			report.Created++
		case "updated":
			if change.ExpectedRevision == "" || item.Revision == change.ExpectedRevision {
				return SyncReport{}, invalid
			}
			report.Updated++
		case "unchanged":
			if change.ExpectedRevision != "" && item.Revision != change.ExpectedRevision {
				return SyncReport{}, invalid
			}
			report.Unchanged++
		case "removed":
			report.Removed++
		default:
			return SyncReport{}, invalid
		}
		report.Results[i] = item
	}
	if report.Created != *wire.Created || report.Updated != *wire.Updated || report.Unchanged != *wire.Unchanged || report.Removed != *wire.Removed {
		return SyncReport{}, invalid
	}
	return report, nil
}
