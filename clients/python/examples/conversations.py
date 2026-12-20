"""From the root, run PYTHONPATH=clients/python python3 clients/python/examples/conversations.py."""

import asyncio
import json
import os
import sys
from collections.abc import Awaitable
from inspect import isawaitable
from typing import TypeVar, cast

from dsh_app_sdk import (
    AsyncDshClient,
    Client,
    ClientError,
    ConversationAnswers,
    ConversationDecision,
    ConversationList,
    ConversationSnapshot,
    ConversationTurn,
    validate_conversation_answers,
)

USAGE = (
    "Usage: PYTHONPATH=clients/python python3 clients/python/examples/conversations.py "
    "[--cards] [--async] COMMAND\n"
    "  list | read THREAD | turn THREAD TURN | send THREAD TURN INPUT | answer THREAD TURN QUESTION_ID\n"
    "  review THREAD TURN OWNER DECISION | cancel THREAD TURN\n"
    "Set DSH_APP_URL and DSH_APP_SESSION. For answer, provide one UTF-8 JSON object (up to 2 MiB) "
    "on stdin, then EOF."
)
MAX_ANSWER_BYTES = 2 * 1024 * 1024
ARGUMENT_COUNTS = {"list": 0, "read": 1, "turn": 2, "send": 3, "answer": 3, "review": 4, "cancel": 2}
Result = TypeVar("Result")
CommandResult = ConversationList | ConversationSnapshot | ConversationTurn | None


class CommandError(Exception):
    """Carries a fixed CLI error category."""


def parse_args(args: list[str]) -> tuple[bool, bool, list[str]]:
    options = set()
    while args and args[0] in ("--cards", "--async"):
        options.add(args[0])
        args = args[1:]
    if not args or ARGUMENT_COUNTS.get(args[0]) != len(args) - 1:
        raise CommandError("INVALID_USAGE")
    return "--cards" in options, "--async" in options, args


def unique_fields(pairs: list[tuple[str, object]]) -> dict[str, object]:
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise CommandError("INVALID_ANSWER")
    return fields


def read_answers() -> ConversationAnswers:
    try:
        data = sys.stdin.buffer.read(MAX_ANSWER_BYTES + 1)
        if len(data) > MAX_ANSWER_BYTES:
            raise CommandError("INVALID_ANSWER")
        answers = json.loads(data.decode("utf-8"), object_pairs_hook=unique_fields)
    except (OSError, ValueError, RecursionError):
        raise CommandError("INVALID_ANSWER") from None
    if not isinstance(answers, dict) or any(
        not isinstance(value, str)
        and (not isinstance(value, list) or not all(isinstance(item, str) for item in value))
        for value in answers.values()
    ):
        raise CommandError("INVALID_ANSWER")
    return answers


async def sdk_result(result: Result | Awaitable[Result]) -> Result:
    if isawaitable(result):
        return await result
    return result


async def execute(client: Client | AsyncDshClient, args: list[str]) -> CommandResult:
    match args:
        case ["list"]:
            return await sdk_result(client.list_conversations())
        case ["read", thread]:
            return await sdk_result(client.read_conversation(thread))
        case ["turn", thread, turn_id]:
            return await sdk_result(client.read_conversation_turn(thread, turn_id))
        case ["send", thread, turn_id, text]:
            return await sdk_result(client.send_conversation(thread, text, turn_id=turn_id))
        case ["answer", thread, turn_id, question_id]:
            answers = read_answers()
            snapshot = await sdk_result(client.read_conversation(thread))
            for turn in snapshot["turns"]:
                question = turn.get("question")
                if (
                    turn["id"] != turn_id or turn["status"] != "waiting_input"
                    or question is None or question["id"] != question_id
                ):
                    continue
                try:
                    checked = validate_conversation_answers(question, answers)
                except ClientError:
                    raise CommandError("INVALID_ANSWER") from None
                return await sdk_result(
                    client.answer_conversation(thread, turn_id, checked, question_id=question_id)
                )
            raise CommandError("QUESTION_MISMATCH")
        case ["review", thread, turn_id, owner, decision]:
            return await sdk_result(
                client.review_conversation(
                    thread, turn_id, cast(ConversationDecision, decision), owner=owner,
                )
            )
        case ["cancel", thread, turn_id]:
            return await sdk_result(client.cancel_conversation(thread, turn_id))
    raise CommandError("INVALID_USAGE")


async def run(args: list[str], *, cards: bool, use_async: bool) -> CommandResult:
    url, session = os.environ.get("DSH_APP_URL"), os.environ.get("DSH_APP_SESSION")
    if not url or not session:
        raise CommandError("MISSING_CONFIGURATION")
    try:
        client = (AsyncDshClient if use_async else Client)(url, session, cards=cards)
    except ValueError:
        raise CommandError("INVALID_CONFIGURATION") from None
    if isinstance(client, AsyncDshClient):
        async with client:
            return await execute(client, args)
    return await execute(client, args)


def main() -> int:
    try:
        cards, use_async, args = parse_args(sys.argv[1:])
        result = asyncio.run(run(args, cards=cards, use_async=use_async), debug=False)
    except CommandError as error:
        category = error.args[0]
    except ClientError as error:
        # The conversation SDK exposes a fixed set of public error codes.
        category = error.code
    except KeyboardInterrupt:
        category = "INTERRUPTED"
    except Exception:
        category = "REQUEST_FAILED"
    else:
        try:
            text = json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False)
            with open(sys.stdout.fileno(), "wb", closefd=False) as output:
                output.write((text + "\n").encode("utf-8", "backslashreplace"))
        except (OSError, TypeError, ValueError):
            category = "OUTPUT_ERROR"
        else:
            return 0

    print(category, file=sys.stderr)
    if category == "INVALID_USAGE":
        print(USAGE, file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
