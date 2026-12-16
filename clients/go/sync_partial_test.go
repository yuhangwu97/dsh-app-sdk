package dshapp

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"reflect"
	"testing"
)

var partialChanges = []KnowledgeChange{
	{Op: "upsert", ID: "a", Markdown: "new"},
	{Op: "upsert", ID: "b", Markdown: "edit", ExpectedRevision: "1"},
	{Op: "remove", ID: "c", ExpectedRevision: "2"},
	{Op: "upsert", ID: "d", Markdown: "stale", ExpectedRevision: "3"},
}

func conflictServer(t *testing.T, body string, wantPartial bool) *Client {
	t.Helper()
	return newClient(t, func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var req map[string]any
		if json.Unmarshal(raw, &req) != nil {
			t.Error("bad body")
		}
		if got, ok := req["reportPartial"]; (ok && got != true) || ok != wantPartial {
			t.Errorf("reportPartial on wire = %v (present %v), want %v", got, ok, wantPartial)
		}
		w.Header().Set("X-Request-Id", "sync-42")
		if r.Header.Get("Accept") == "text/event-stream" {
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, statusFrame+"event: error\ndata: "+body+"\n\n")
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(409)
		io.WriteString(w, body)
	})
}

func TestSyncReportPartialReceipts(t *testing.T) {
	body := `{"error":{"code":"REVISION_CONFLICT","completed":[` +
		`{"id":"a","status":"created","revision":"10"},` +
		`{"id":"b","status":"updated","revision":"11"},` +
		`{"id":"c","status":"removed"}]}}`
	want := []SyncResult{{"a", "created", "10"}, {"b", "updated", "11"}, {"c", "removed", ""}}
	client := conflictServer(t, body, true)
	for _, stream := range []bool{false, true} {
		var progress []ProgressFunc
		status := 409
		if stream {
			progress = []ProgressFunc{func(string) {}}
			status = 200
		}
		report, err := client.Sync(context.Background(), SyncRequest{Changes: partialChanges, ReportPartial: true}, progress...)
		checkError(t, err, status, "REVISION_CONFLICT")
		api, ok := AsSyncConflict(err)
		if !ok || !reflect.DeepEqual(api.Completed, want) || api.RequestID != "sync-42" || report.Results != nil {
			t.Fatalf("stream=%v: bad partial receipt %+v, %v", stream, api, err)
		}
		if conflicted := partialChanges[len(api.Completed)]; conflicted.ID != "d" {
			t.Fatalf("wrong conflicting change %v", conflicted)
		}
	}
}

func TestSyncConflictWithoutReceipts(t *testing.T) {
	// Preflight conflict: completed is omitted.
	client := conflictServer(t, `{"error":{"code":"REVISION_CONFLICT"}}`, true)
	_, err := client.Sync(context.Background(), SyncRequest{Changes: partialChanges, ReportPartial: true})
	api, ok := AsSyncConflict(err)
	if !ok || api.Status != 409 || api.Completed != nil {
		t.Fatalf("bad preflight conflict %+v", api)
	}
	// Write race on the first document: an empty, non-nil prefix.
	client = conflictServer(t, `{"error":{"code":"REVISION_CONFLICT","completed":[]}}`, true)
	_, err = client.Sync(context.Background(), SyncRequest{Changes: partialChanges, ReportPartial: true})
	if api, ok = AsSyncConflict(err); !ok || api.Completed == nil || len(api.Completed) != 0 {
		t.Fatalf("bad empty prefix %+v", api)
	}
	// Without ReportPartial the flag is omitted from the wire.
	client = conflictServer(t, `{"error":{"code":"MEMORY_CONFLICT"}}`, false)
	_, err = client.Sync(context.Background(), SyncRequest{Changes: partialChanges})
	checkError(t, err, 409, "MEMORY_CONFLICT")
	if _, ok := AsSyncConflict(err); ok {
		t.Fatal("non-revision conflict reported as sync conflict")
	}
	if _, ok := AsSyncConflict(errors.New("other")); ok {
		t.Fatal("plain error reported as sync conflict")
	}
}

func TestSyncRejectsInvalidPartialReceipts(t *testing.T) {
	for name, completed := range map[string]string{
		"not array":        `{"id":"a"}`,
		"wrong id":         `[{"id":"z","status":"created","revision":"10"}]`,
		"out of order":     `[{"id":"b","status":"updated","revision":"11"}]`,
		"full batch":       `[{"id":"a","status":"created","revision":"1"},{"id":"b","status":"updated","revision":"5"},{"id":"c","status":"removed"},{"id":"d","status":"updated","revision":"9"}]`,
		"missing revision": `[{"id":"a","status":"created"}]`,
		"removed revision": `[{"id":"a","status":"created","revision":"1"},{"id":"b","status":"updated","revision":"5"},{"id":"c","status":"removed","revision":"6"}]`,
		"bad status":       `[{"id":"a","status":"private","revision":"1"}]`,
		"remove mismatch":  `[{"id":"a","status":"removed"}]`,
		"stale update":     `[{"id":"a","status":"created","revision":"1"},{"id":"b","status":"updated","revision":"1"}]`,
	} {
		t.Run(name, func(t *testing.T) {
			client := conflictServer(t, `{"error":{"code":"REVISION_CONFLICT","completed":`+completed+`}}`, true)
			_, err := client.Sync(context.Background(), SyncRequest{Changes: partialChanges, ReportPartial: true})
			checkError(t, err, 409, "INVALID_RESPONSE")
			if _, ok := AsSyncConflict(err); ok {
				t.Fatal("accepted invalid receipt")
			}
		})
	}
	// A receipt is never trusted for a request that did not ask for one.
	client := conflictServer(t, `{"error":{"code":"REVISION_CONFLICT","completed":[]}}`, false)
	_, err := client.Sync(context.Background(), SyncRequest{Changes: partialChanges})
	checkError(t, err, 409, "INVALID_RESPONSE")
}

func TestSyncReportPartialSuccessUnchanged(t *testing.T) {
	client := newClient(t, func(w http.ResponseWriter, r *http.Request) {
		var req SyncRequest
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()
		if dec.Decode(&req) != nil || !req.ReportPartial {
			t.Error("reportPartial missing")
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"dryRun":false,"created":1,"updated":0,"unchanged":0,"removed":0,"results":[{"id":"a","status":"created","revision":"1"}]}`)
	})
	report, err := client.Sync(context.Background(), SyncRequest{Changes: partialChanges[:1], ReportPartial: true})
	if err != nil || report.Created != 1 || report.Results[0].Revision != "1" {
		t.Fatalf("bad report %v, %v", report, err)
	}
}
