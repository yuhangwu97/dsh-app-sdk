"""Unit tests for in-process knowledge indexes (text & Markdown) and cited Q&A."""

from __future__ import annotations

import asyncio
import json
import unittest

from dsh_app_sdk import (
    AppError,
    DocumentRevisionConflict,
    Principal,
    ScriptedModel,
    aask_knowledge,
    ask_knowledge,
    assert_sources,
    create_agent,
    keywords,
    markdown_knowledge,
    text_knowledge,
)


class KnowledgeTests(unittest.TestCase):
    def test_keywords_han_bigrams_and_words(self) -> None:
        q_terms = keywords("退货期限 30days")
        self.assertEqual(q_terms, {"退货", "货期", "期限", "30days"})

        idx_terms = keywords("退货期限", indexing=True)
        self.assertTrue({"退", "货", "期", "限", "退货", "货期", "期限"}.issubset(idx_terms))

        # Single Han character query still matches indexed character
        self.assertEqual(keywords("天"), {"天"})

    def test_text_knowledge_tenant_and_reader_acl(self) -> None:
        kb = text_knowledge(
            [
                {
                    "id": "p1",
                    "revision": "r1",
                    "text": "Returns accepted within 30 days.",
                    "tenant": "acme",
                    "readers": ["alice"],
                },
                {
                    "id": "p2",
                    "revision": "r1",
                    "text": "Returns accepted within 14 days.",
                    "tenant": "other",
                },
            ]
        )
        alice = Principal("acme", "alice")
        bob = Principal("acme", "bob")
        eve = Principal("other", "eve")

        self.assertEqual([p["id"] for p in kb.search("returns days", alice)], ["p1"])
        self.assertEqual(kb.search("returns", bob), [])
        self.assertEqual([p["id"] for p in kb.search("returns", eve)], ["p2"])

        with self.assertRaises(AppError) as ctx:
            kb.search("returns", alice, limit=0)
        self.assertEqual(ctx.exception.code, "INVALID_INPUT")

    def test_markdown_knowledge_revisions_acl_chinese_and_reload(self) -> None:
        kb = markdown_knowledge()
        alice = Principal("acme", "alice")
        bob = Principal("acme", "bob")

        kb.upsert(
            {
                "tenant": "acme",
                "id": "handbook",
                "revision": "v1",
                "readers": ["alice"],
                "markdown": "# 售后政策\n\n商品签收后退货期限为30天。\n\n```text\nCODE_BLOCK\n```",
            }
        )
        # Optimistic revision conflict on duplicate create / wrong expected_revision / same rev
        with self.assertRaises(DocumentRevisionConflict) as ctx:
            kb.upsert({"tenant": "acme", "id": "handbook", "revision": "v2", "markdown": "body"})
        self.assertEqual(ctx.exception.code, "REVISION_CONFLICT")

        with self.assertRaises(DocumentRevisionConflict):
            kb.upsert(
                {"tenant": "acme", "id": "handbook", "revision": "v1", "markdown": "body"},
                expected_revision="v1",
            )

        # Malformed markdown leaves existing revision intact
        with self.assertRaises(AppError) as ctx:
            kb.upsert(
                {"tenant": "acme", "id": "handbook", "revision": "v2", "markdown": "# Only Heading"},
                expected_revision="v1",
            )
        self.assertEqual(ctx.exception.code, "INVALID_INPUT")
        self.assertEqual(kb.search("退货期限", alice)[0]["revision"], "v1")

        # Update omitting readers preserves existing ACL
        kb.upsert(
            {
                "tenant": "acme",
                "id": "handbook",
                "revision": "v2",
                "markdown": "# 售后政策\n\n商品签收后退货期限为45天。",
            },
            expected_revision="v1",
        )
        res = kb.search("退货期限", alice)
        self.assertEqual(len(res), 1)
        self.assertEqual(res[0]["id"], "handbook#p1")
        self.assertEqual(res[0]["revision"], "v2")
        self.assertIn("售后政策", res[0]["text"])
        self.assertEqual(kb.search("退货期限", bob), [])

        # Reload enforces same ACL & validates chunk IDs
        self.assertEqual(len(kb.reload(["handbook#p1"], alice)), 1)
        self.assertEqual(kb.reload(["handbook#p1"], bob), [])
        with self.assertRaises(AppError) as ctx:
            kb.reload(["not-a-chunk-id"], alice)
        self.assertEqual(ctx.exception.code, "INVALID_INPUT")

        # Remove with wrong revision fails; absent returns False; right revision returns True
        with self.assertRaises(DocumentRevisionConflict):
            kb.remove("acme", "handbook", "v1")
        self.assertTrue(kb.remove("acme", "handbook", "v2"))
        self.assertFalse(kb.remove("acme", "handbook", "v2"))

    def test_ask_knowledge_citations_validator_and_toctou_reload(self) -> None:
        alice = Principal("acme", "alice")
        kb = markdown_knowledge()
        kb.upsert(
            {
                "tenant": "acme",
                "id": "policy",
                "revision": "r1",
                "markdown": "Refunds are processed within 30 days.\n\nGift cards are non-refundable.",
            }
        )

        # Valid cited answer (sync & async)
        agent = create_agent(
            model=ScriptedModel(
                json.dumps({"answer": "Refunds take 30 days.", "citations": [1, 1]})
            )
        )
        ans = ask_knowledge(
            agent,
            kb,
            "refunds",
            "How long do refunds take?",
            alice,
            validate_answer=lambda cand: "30 days" in cand.answer and len(cand.citations) == 1,
        )
        self.assertEqual(ans["answer"], "Refunds take 30 days.")
        self.assertEqual(ans["citations"], [{"id": "policy#p1", "revision": "r1"}])

        aans = asyncio.run(aask_knowledge(agent, kb, "refunds", "How long?", alice))
        self.assertEqual(aans, ans)

        # Non-JSON model reply -> INVALID_OUTPUT
        bad_json_agent = create_agent(model=ScriptedModel("not json"))
        with self.assertRaises(AppError) as ctx:
            ask_knowledge(bad_json_agent, kb, "refunds", "How long?", alice)
        self.assertEqual(ctx.exception.code, "INVALID_OUTPUT")

        # Out-of-range citation -> INSUFFICIENT_EVIDENCE
        bad_cit_agent = create_agent(
            model=ScriptedModel(json.dumps({"answer": "30 days", "citations": [99]}))
        )
        with self.assertRaises(AppError) as ctx:
            ask_knowledge(bad_cit_agent, kb, "refunds", "How long?", alice)
        self.assertEqual(ctx.exception.code, "INSUFFICIENT_EVIDENCE")

        # Validator returning False or throwing -> INSUFFICIENT_EVIDENCE (no leakage)
        with self.assertRaises(AppError) as ctx:
            ask_knowledge(
                agent,
                kb,
                "refunds",
                "How long?",
                alice,
                validate_answer=lambda cand: (_ for _ in ()).throw(RuntimeError("INTERNAL_SECRET")),
            )
        self.assertEqual(ctx.exception.code, "INSUFFICIENT_EVIDENCE")
        self.assertNotIn("INTERNAL_SECRET", str(ctx.exception))

        # TOCTOU: mutating document mid-flight during model run invalidates answer via reload!
        def mutating_model(messages, step):
            kb.upsert(
                {
                    "tenant": "acme",
                    "id": "policy",
                    "revision": "r2",
                    "markdown": "Refunds are processed within 7 days.",
                },
                expected_revision="r1",
            )
            return json.dumps({"answer": "Refunds take 30 days.", "citations": [1]})

        stale_agent = create_agent(model=ScriptedModel(mutating_model))
        with self.assertRaises(AppError) as ctx:
            ask_knowledge(stale_agent, kb, "refunds", "How long?", alice)
        self.assertEqual(ctx.exception.code, "INSUFFICIENT_EVIDENCE")

        # TOCTOU during validate_answer also triggers reload recheck!
        def mutating_validator(cand):
            kb.remove("acme", "policy", "r2")
            return True

        with self.assertRaises(AppError) as ctx:
            ask_knowledge(agent, kb, "refunds", "How long?", alice, validate_answer=mutating_validator)
        self.assertEqual(ctx.exception.code, "INSUFFICIENT_EVIDENCE")

        # assert_sources directly detects text/revision mismatch
        with self.assertRaises(AppError) as ctx:
            assert_sources(
                [{"id": "a#p1", "revision": "r1", "text": "old"}],
                [{"id": "a#p1", "revision": "r1", "text": "changed"}],
            )
        self.assertEqual(ctx.exception.code, "INSUFFICIENT_EVIDENCE")


if __name__ == "__main__":
    unittest.main()
