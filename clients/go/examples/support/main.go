// Command support exercises a running examples/server.mjs gateway using synthetic orders.
package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	base := os.Getenv("DSH_APP_URL")
	if base == "" {
		base = "http://127.0.0.1:8787"
	}
	session := os.Getenv("DSH_APP_SESSION")
	if session == "" {
		u, err := url.Parse(base)
		if err != nil || !(strings.EqualFold(u.Hostname(), "localhost") || net.ParseIP(u.Hostname()).IsLoopback()) {
			return errors.New("set DSH_APP_SESSION for a remote gateway")
		}
		session = "demo-session"
	}
	client, err := dshapp.New(base, session)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()

	agent, err := client.Run(ctx, "Check order A41")
	if err != nil {
		return err
	}
	if !slices.Contains(agent.Receipts, "lookup_order") || !strings.Contains(agent.Text, "A41") {
		return errors.New("missing order lookup")
	}
	rows, err := client.Search(ctx, "returns", 1)
	if err != nil {
		return err
	}
	if len(rows) != 1 || rows[0].ID != "returns#p1" {
		return errors.New("unexpected returns policy")
	}
	answer, err := client.Ask(ctx, "returns", "How long can I return an order?")
	if err != nil {
		return err
	}
	if len(answer.Citations) != 1 || answer.Citations[0].ID != rows[0].ID || answer.Citations[0].Revision != rows[0].Revision || !strings.Contains(answer.Answer, "7 days") {
		return errors.New("unexpected answer or citation")
	}
	team, err := client.Team(ctx, "Check order A41")
	if err != nil {
		return err
	}
	if !slices.Contains(team.Receipts, "delegate") || team.Text != agent.Text {
		return errors.New("team did not confirm order")
	}

	thread := "go-support"
	for _, input := range []string{"Remember order A41", "When was it delivered?"} {
		processing := false
		reply, err := client.Chat(ctx, thread, input, func(status string) {
			if status == "processing" {
				processing = true
			}
		})
		if err != nil {
			return err
		}
		if !processing || reply.Text != team.Text || !slices.Contains(reply.Receipts, "delegate") {
			return errors.New("unexpected conversation result")
		}
	}
	// A term absent from the fixture must fail before any model call.
	_, err = client.Ask(ctx, "nonexistentpolicyxyz", "Any details?")
	var api *dshapp.APIError
	if !errors.As(err, &api) || api.Status != 422 || api.Code != "INSUFFICIENT_EVIDENCE" {
		return errors.New("expected an insufficient-evidence response")
	}
	fmt.Println("PASS Go run, search, cited ask, team, two SSE chat turns and 422 INSUFFICIENT_EVIDENCE")
	return nil
}
