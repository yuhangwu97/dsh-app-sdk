package dshapp_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"

	dshapp "github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

func TestTextKnowledgeTenantAndReaderACL(t *testing.T) {
	ctx := context.Background()
	kb := dshapp.NewTextKnowledge([]dshapp.TextDocument{
		{Tenant: "acme", ID: "pub", Revision: "r1", Text: "Return policy allows 30 days for standard items."},
		{Tenant: "acme", ID: "vip", Revision: "r1", Text: "VIP return policy extends window to 60 days.", Readers: []string{"alice"}},
		{Tenant: "acme", ID: "none", Revision: "r1", Text: "Hidden return note.", Readers: []string{}},
		{Tenant: "other", ID: "other", Revision: "r1", Text: "Other tenant return policy."},
	})

	alice := dshapp.Principal{Tenant: "acme", User: "alice"}
	bob := dshapp.Principal{Tenant: "acme", User: "bob"}

	resAlice, err := kb.Search(ctx, "return policy", alice, 0)
	if err != nil {
		t.Fatalf("alice search failed: %v", err)
	}
	if len(resAlice) != 2 {
		t.Fatalf("expected 2 passages for alice, got %+v", resAlice)
	}

	resBob, err := kb.Search(ctx, "return policy", bob, 0)
	if err != nil {
		t.Fatalf("bob search failed: %v", err)
	}
	if len(resBob) != 1 || resBob[0].ID != "pub" {
		t.Fatalf("expected only pub for bob, got %+v", resBob)
	}

	if _, err := kb.Search(ctx, "   ", alice, 5); !dshapp.HasErrorCode(err, dshapp.ErrInvalidInput) {
		t.Fatalf("expected INVALID_INPUT on blank query, got %v", err)
	}
	if _, err := kb.Search(ctx, "return", dshapp.Principal{}, 5); !dshapp.HasErrorCode(err, dshapp.ErrDenied) {
		t.Fatalf("expected DENIED on empty principal, got %v", err)
	}
}

func TestMarkdownKnowledgeChunkingHanBigramsAndRevisionConcurrency(t *testing.T) {
	ctx := context.Background()
	mk := dshapp.NewMarkdownKnowledge()
	alice := dshapp.Principal{Tenant: "acme", User: "alice"}
	bob := dshapp.Principal{Tenant: "acme", User: "bob"}

	doc := dshapp.MarkdownDocument{
		Tenant:   "acme",
		ID:       "returns",
		Revision: "v1",
		Readers:  []string{"alice"},
		Markdown: "# 售后政策\n## 退货\n标准商品支持7天无理由退货期限说明。\n\n```json\n{\"days\": 7}\n```\n\nFullwidth code ＡＢＣ１２３ applies.",
	}
	if err := mk.Upsert(doc, ""); err != nil {
		t.Fatalf("Upsert v1 failed: %v", err)
	}

	// Han bigram query matches without whitespace separators; chunk 1 matches 3 bigrams ("退货","货期","期限") and ranks first above chunks sharing the "退货" heading.
	hits, err := mk.Search(ctx, "退货期限", alice, 5)
	if err != nil || len(hits) != 3 || hits[0].ID != "returns#p1" || !strings.Contains(hits[0].Text, "售后政策 / 退货") {
		t.Fatalf("expected Han bigram top hit with heading context, got hits=%+v err=%v", hits, err)
	}

	// Fullwidth ASCII normalization.
	fwHits, err := mk.Search(ctx, "abc123", alice, 5)
	if err != nil || len(fwHits) != 1 || fwHits[0].ID != "returns#p3" {
		t.Fatalf("expected fullwidth hit on chunk 3, got hits=%+v err=%v", fwHits, err)
	}

	// Reader ACL enforced on Search and Reload.
	bobHits, err := mk.Search(ctx, "退货期限", bob, 5)
	if err != nil || len(bobHits) != 0 {
		t.Fatalf("expected bob to see 0 hits, got %+v, %v", bobHits, err)
	}
	bobReload, err := mk.Reload(ctx, []string{"returns#p1"}, bob)
	if err != nil || len(bobReload) != 0 {
		t.Fatalf("expected bob Reload to see 0 passages, got %+v, %v", bobReload, err)
	}

	// Optimistic concurrency conflict on wrong expectedRevision or duplicate revision.
	if err := mk.Upsert(dshapp.MarkdownDocument{
		Tenant: "acme", ID: "returns", Revision: "v2", Markdown: "Updated body.",
	}, "wrong-rev"); !dshapp.HasErrorCode(err, dshapp.ErrRevisionConflict) {
		t.Fatalf("expected REVISION_CONFLICT on wrong expectedRevision, got %v", err)
	}
	if err := mk.Upsert(dshapp.MarkdownDocument{
		Tenant: "acme", ID: "returns", Revision: "v1", Markdown: "Same rev.",
	}, "v1"); !dshapp.HasErrorCode(err, dshapp.ErrRevisionConflict) {
		t.Fatalf("expected REVISION_CONFLICT on unchanged revision, got %v", err)
	}

	// Malformed bodyless update leaves v1 intact.
	if err := mk.Upsert(dshapp.MarkdownDocument{
		Tenant: "acme", ID: "returns", Revision: "v2", Markdown: "# Heading only",
	}, "v1"); !dshapp.HasErrorCode(err, dshapp.ErrInvalidInput) {
		t.Fatalf("expected INVALID_INPUT for heading-only doc, got %v", err)
	}

	// Valid update with nil Readers preserves existing ACL (alice only).
	if err := mk.Upsert(dshapp.MarkdownDocument{
		Tenant: "acme", ID: "returns", Revision: "v2", Markdown: "# 售后政策\n现已升级为15天退货期限。",
	}, "v1"); err != nil {
		t.Fatalf("Upsert v2 failed: %v", err)
	}
	if hits, _ := mk.Search(ctx, "退货期限", bob, 5); len(hits) != 0 {
		t.Fatalf("expected preserved ACL to block bob after update")
	}

	// Remove with wrong revision conflicts; right revision removes.
	if _, err := mk.Remove("acme", "returns", "v1"); !dshapp.HasErrorCode(err, dshapp.ErrRevisionConflict) {
		t.Fatalf("expected REVISION_CONFLICT on Remove with stale rev, got %v", err)
	}
	removed, err := mk.Remove("acme", "returns", "v2")
	if err != nil || !removed {
		t.Fatalf("expected successful Remove, got removed=%v err=%v", removed, err)
	}
	removedAgain, err := mk.Remove("acme", "returns", "v2")
	if err != nil || removedAgain {
		t.Fatalf("expected (false, nil) on absent Remove, got %v, %v", removedAgain, err)
	}
}

func TestAskKnowledgeCitationsAndTOCTOURecheck(t *testing.T) {
	ctx := context.Background()
	alice := dshapp.Principal{Tenant: "acme", User: "alice"}

	mk := dshapp.NewMarkdownKnowledge()
	_ = mk.Upsert(dshapp.MarkdownDocument{
		Tenant:   "acme",
		ID:       "policy",
		Revision: "r1",
		Markdown: "# Returns\nUnopened items can be returned within 30 days.\n\nGift cards are non-refundable.",
	}, "")

	// 1) Happy path with duplicate citations deduplicated and verified.
	agent, _ := dshapp.NewAgent(dshapp.AgentConfig{
		Model: dshapp.ScriptedModel(dshapp.ScriptText(`{"answer":"Unopened items have a 30-day return window.","citations":[1,1]}`)),
	})
	ans, err := dshapp.AskKnowledge(ctx, dshapp.AskOptions{
		Agent:     agent,
		Knowledge: mk,
		Query:     "returned 30 days",
		Question:  "How long is the return window?",
		ValidateAnswer: func(_ context.Context, c dshapp.AnswerCandidate) (bool, error) {
			return strings.Contains(c.Answer, "30-day") && len(c.Citations) == 1, nil
		},
	}, alice)
	if err != nil {
		t.Fatalf("AskKnowledge failed: %v", err)
	}
	if ans.Answer != "Unopened items have a 30-day return window." || len(ans.Citations) != 1 || ans.Citations[0].ID != "policy#p1" || ans.Citations[0].Revision != "r1" {
		t.Fatalf("unexpected Answer: %+v", ans)
	}

	// 2) Strict JSON failures: invalid JSON -> INVALID_OUTPUT; extra field / out-of-range -> INSUFFICIENT_EVIDENCE.
	badJSONAgent, _ := dshapp.NewAgent(dshapp.AgentConfig{
		Model: dshapp.ScriptedModel(dshapp.ScriptText("not json at all")),
	})
	if _, err := dshapp.AskKnowledge(ctx, dshapp.AskOptions{
		Agent: badJSONAgent, Knowledge: mk, Query: "returned", Question: "Q?",
	}, alice); !dshapp.HasErrorCode(err, dshapp.ErrInvalidOutput) {
		t.Fatalf("expected INVALID_OUTPUT for non-JSON, got %v", err)
	}

	extraKeyAgent, _ := dshapp.NewAgent(dshapp.AgentConfig{
		Model: dshapp.ScriptedModel(dshapp.ScriptText(`{"answer":"ok","citations":[1],"extra":true}`)),
	})
	if _, err := dshapp.AskKnowledge(ctx, dshapp.AskOptions{
		Agent: extraKeyAgent, Knowledge: mk, Query: "returned", Question: "Q?",
	}, alice); !dshapp.HasErrorCode(err, dshapp.ErrInsufficientEvidence) {
		t.Fatalf("expected INSUFFICIENT_EVIDENCE for extra JSON key, got %v", err)
	}

	outOfRangeAgent, _ := dshapp.NewAgent(dshapp.AgentConfig{
		Model: dshapp.ScriptedModel(dshapp.ScriptText(`{"answer":"ok","citations":[99]}`)),
	})
	if _, err := dshapp.AskKnowledge(ctx, dshapp.AskOptions{
		Agent: outOfRangeAgent, Knowledge: mk, Query: "returned", Question: "Q?",
	}, alice); !dshapp.HasErrorCode(err, dshapp.ErrInsufficientEvidence) {
		t.Fatalf("expected INSUFFICIENT_EVIDENCE for out-of-range citation, got %v", err)
	}

	// 3) TOCTOU: document updated while Agent.Run is executing -> caught on Reload -> INSUFFICIENT_EVIDENCE!
	toctouAgent, _ := dshapp.NewAgent(dshapp.AgentConfig{
		Model: dshapp.ScriptedModel(dshapp.ScriptFunc(func(_ context.Context, _ dshapp.ModelRequest, _ int) (dshapp.ModelResponse, error) {
			// Simulate concurrent revision change mid-flight!
			_ = mk.Upsert(dshapp.MarkdownDocument{
				Tenant:   "acme",
				ID:       "policy",
				Revision: "r2",
				Markdown: "# Returns\nUnopened items can be returned within 14 days.",
			}, "r1")
			return dshapp.ModelResponse{Text: `{"answer":"30 days","citations":[1]}`}, nil
		})),
	})
	if _, err := dshapp.AskKnowledge(ctx, dshapp.AskOptions{
		Agent: toctouAgent, Knowledge: mk, Query: "returned", Question: "How long?",
	}, alice); !dshapp.HasErrorCode(err, dshapp.ErrInsufficientEvidence) {
		t.Fatalf("expected INSUFFICIENT_EVIDENCE after mid-flight revision update, got %v", err)
	}

	// 4) ValidateAnswer rejection or error -> INSUFFICIENT_EVIDENCE without leaking error text.
	valFailAgent, _ := dshapp.NewAgent(dshapp.AgentConfig{
		Model: dshapp.ScriptedModel(dshapp.ScriptText(`{"answer":"14 days","citations":[1]}`)),
	})
	_, err = dshapp.AskKnowledge(ctx, dshapp.AskOptions{
		Agent: valFailAgent, Knowledge: mk, Query: "returned", Question: "How long?",
		ValidateAnswer: func(context.Context, dshapp.AnswerCandidate) (bool, error) {
			return false, errors.New("sensitive validator db error")
		},
	}, alice)
	if !dshapp.HasErrorCode(err, dshapp.ErrInsufficientEvidence) || strings.Contains(err.Error(), "sensitive") {
		t.Fatalf("expected safe INSUFFICIENT_EVIDENCE, got %v", err)
	}

	// 5) TOCTOU during ValidateAnswer: document removed while validator runs -> caught on second Reload!
	valToctouAgent, _ := dshapp.NewAgent(dshapp.AgentConfig{
		Model: dshapp.ScriptedModel(dshapp.ScriptText(`{"answer":"14 days","citations":[1]}`)),
	})
	_, err = dshapp.AskKnowledge(ctx, dshapp.AskOptions{
		Agent: valToctouAgent, Knowledge: mk, Query: "returned", Question: "How long?",
		ValidateAnswer: func(context.Context, dshapp.AnswerCandidate) (bool, error) {
			_, _ = mk.Remove("acme", "policy", "r2")
			return true, nil
		},
	}, alice)
	if !dshapp.HasErrorCode(err, dshapp.ErrInsufficientEvidence) {
		t.Fatalf("expected INSUFFICIENT_EVIDENCE on post-validator TOCTOU removal, got %v", err)
	}
}

func TestMarkdownKnowledgeConcurrentAccess(t *testing.T) {
	mk := dshapp.NewMarkdownKnowledge()
	_ = mk.Upsert(dshapp.MarkdownDocument{
		Tenant: "acme", ID: "doc", Revision: "r0", Markdown: "Initial policy content.",
	}, "")
	who := dshapp.Principal{Tenant: "acme", User: "alice"}

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			for j := 0; j < 20; j++ {
				_, _ = mk.Search(context.Background(), "policy", who, 5)
				_, _ = mk.Reload(context.Background(), []string{"doc#p1"}, who)
			}
		}(i)
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		prev := "r0"
		for k := 1; k <= 10; k++ {
			next := fmt.Sprintf("r%d", k)
			if err := mk.Upsert(dshapp.MarkdownDocument{
				Tenant: "acme", ID: "doc", Revision: next, Markdown: fmt.Sprintf("Updated policy version %d.", k),
			}, prev); err == nil {
				prev = next
			}
		}
	}()
	wg.Wait()
}
