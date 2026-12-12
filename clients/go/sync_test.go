package dshapp

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"reflect"
	"testing"
)

func TestSyncJSONAndSSE(t *testing.T) {
	changes := []KnowledgeChange{
		{Op: "upsert", ID: "a", Markdown: "新内容"},
		{Op: "upsert", ID: "b", Markdown: "updated", ExpectedRevision: "1"},
		{Op: "upsert", ID: "c", Markdown: "original", ExpectedRevision: "2"},
		{Op: "remove", ID: "d", ExpectedRevision: "3"},
	}
	client := newClient(t, func(w http.ResponseWriter, r *http.Request) {
		var req SyncRequest
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()
		if r.Method != "POST" || r.URL.Path != "/v1/sync" || r.Header.Get("Authorization") != "Bearer test-session" || dec.Decode(&req) != nil || !reflect.DeepEqual(req.Changes, changes) {
			t.Error("wrong sync request")
		}
		report := SyncReport{req.DryRun, 1, 1, 1, 1, []SyncResult{{"a", "created", "4"}, {"b", "updated", "5"}, {"c", "unchanged", "2"}, {"d", "removed", ""}}}
		if req.DryRun {
			report.Results[0].Revision = ""
			report.Results[1].Revision = ""
		}
		body, err := json.Marshal(report)
		if err != nil {
			t.Error(err)
		}
		w.Header().Set("Content-Type", r.Header.Get("Accept"))
		if r.Header.Get("Accept") == "text/event-stream" {
			io.WriteString(w, statusFrame+"event: response\ndata: "+string(body)+"\n\n")
		} else {
			w.Write(body)
		}
	})
	for _, dry := range []bool{false, true} {
		req := SyncRequest{Changes: append([]KnowledgeChange(nil), changes...), DryRun: dry}
		want, err := client.Sync(context.Background(), req)
		if err != nil || want.DryRun != dry || want.Results[2].Revision != "2" || (want.Results[0].Revision == "") != dry {
			t.Fatalf("bad report %v, %v", want, err)
		}
		var progress string
		got, err := client.Sync(context.Background(), req, func(s string) {
			progress = s
			req.Changes[0].ID = "edited-after-sending"
		})
		if err != nil || progress != "processing" || !reflect.DeepEqual(got, want) {
			t.Fatalf("stream mismatch %v, %v", got, err)
		}
	}
}

func TestSyncRejectsInvalidChanges(t *testing.T) {
	client := newClient(t, func(http.ResponseWriter, *http.Request) { t.Error("sent invalid request") })
	valid := KnowledgeChange{Op: "upsert", ID: "d", Markdown: "text"}
	for _, changes := range [][]KnowledgeChange{
		nil, {valid, valid}, make([]KnowledgeChange, 101),
		{{Op: "upsert", ID: "d", Markdown: " "}}, {{Op: "remove", ID: "d"}},
		{{Op: "remove", ID: "d", ExpectedRevision: "1", Markdown: "text"}},
		{{Op: "replace", ID: "d", Markdown: "text"}},
		{{Op: "upsert", ID: "\x00", Markdown: "text"}}, {{Op: "upsert", ID: "d", Markdown: "\xff"}},
	} {
		_, err := client.Sync(context.Background(), SyncRequest{Changes: changes})
		checkError(t, err, 0, "INVALID_INPUT")
	}
	if _, err := New("https://gateway.example", "demo-editor"); err == nil {
		t.Error("accepted public editor token on remote host")
	}
}

func TestSyncRejectsMismatchedResults(t *testing.T) {
	for _, bad := range []string{
		`{"results":[{"id":"d","status":"created","revision":"1"}],"created":1}`,
		`{"dryRun":true,"created":1,"updated":0,"unchanged":0,"removed":0,"results":[{"id":"d","status":"created"}]}`,
		`{"dryRun":false,"created":1,"updated":0,"unchanged":0,"removed":0,"results":[]}`,
		`{"dryRun":false,"created":1,"updated":0,"unchanged":0,"removed":0,"results":[{"id":"d","status":"created"}]}`,
		`{"dryRun":false,"created":1,"updated":0,"unchanged":0,"removed":0,"results":[{"id":"other","status":"created","revision":"1"}]}`,
		`{"dryRun":false,"created":0,"updated":0,"unchanged":0,"removed":1,"results":[{"id":"d","status":"removed"}]}`,
		`{"dryRun":false,"created":2,"updated":0,"unchanged":0,"removed":0,"results":[{"id":"d","status":"created","revision":"1"}]}`,
	} {
		client := newClient(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, bad)
		})
		_, err := client.Sync(context.Background(), SyncRequest{Changes: []KnowledgeChange{{Op: "upsert", ID: "d", Markdown: "text"}}})
		checkError(t, err, 200, "INVALID_RESPONSE")
	}
}
