// Command workflow publishes a synthetic note to the local editor demo.
package main

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"log"
	"os"
	"time"

	"github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

func main() {
	base := os.Getenv("DSH_APP_URL")
	if base == "" {
		base = "http://127.0.0.1:8787"
	}
	session := os.Getenv("DSH_APP_SESSION")
	if session == "" {
		session = "demo-editor"
	}
	if session != "demo-editor" {
		log.Fatal("Use the local demo-editor session for this write example")
	}
	client, err := dshapp.New(base, session)
	if err != nil {
		log.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := publish(ctx, client); err != nil {
		log.Fatal(err)
	}
	fmt.Println("Go OK: preview, publish via SSE, skip unchanged write, verify revision, remove")
}

func publish(ctx context.Context, client *dshapp.Client) (err error) {
	var nonce [8]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return err
	}
	id := fmt.Sprintf("goguide%x", nonce)
	changes := []dshapp.KnowledgeChange{{Op: "upsert", ID: id, Markdown: id + " Store receipts for 30 days."}}
	type report = dshapp.SyncReport
	var revision string
	defer func() {
		if revision == "" {
			return
		}
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		_, removeErr := client.Sync(cleanup, dshapp.SyncRequest{Changes: []dshapp.KnowledgeChange{
			{Op: "remove", ID: id, ExpectedRevision: revision},
		}})
		err = errors.Join(err, removeErr)
	}()

	flow, err := dshapp.NewWorkflow(
		dshapp.Step[report]{Name: "preview", Run: func(ctx context.Context, _ report) (report, error) {
			return client.Sync(ctx, dshapp.SyncRequest{Changes: changes, DryRun: true})
		}},
		dshapp.Step[report]{
			Name: "publish",
			When: func(r report) bool { return r.Created == 1 },
			Run: func(ctx context.Context, _ report) (report, error) {
				r, err := client.Sync(ctx, dshapp.SyncRequest{Changes: changes}, func(status string) { fmt.Println(status) })
				if err == nil && r.Created == 1 {
					revision = r.Results[0].Revision
				}
				return r, err
			},
		},
		dshapp.Step[report]{Name: "verify", Run: func(ctx context.Context, r report) (report, error) {
			hits, err := client.Search(ctx, id, 1)
			if err != nil {
				return r, err
			}
			if len(hits) != 1 || hits[0].ID != id+"#p1" || hits[0].Revision != r.Results[0].Revision {
				return r, errors.New("expected a matching document revision")
			}
			return r, nil
		}},
	)
	if err != nil {
		return err
	}
	first, err := flow.Run(ctx, report{})
	if err != nil {
		return err
	}
	if first.DryRun || first.Created != 1 {
		return errors.New("expected a new document")
	}
	again, err := flow.Run(ctx, report{})
	if err != nil {
		return err
	}
	if !again.DryRun || again.Unchanged != 1 || again.Results[0].Revision != revision {
		return errors.New("expected an unchanged document")
	}
	return nil
}
