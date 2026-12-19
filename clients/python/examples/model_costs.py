"""Backend only. After an uncertain write, read the receipt or batch."""

import asyncio
import json
import os
import sys
from collections.abc import Awaitable, Callable
from inspect import isawaitable

from dsh_app_sdk import (
    AsyncDshClient,
    Client,
    ClientError,
    ModelBillBatch,
    ModelCostRef,
    ModelCostRow,
    ModelCostSummary,
)

USAGE = (
    "Usage: PYTHONPATH=clients/python python3 clients/python/examples/model_costs.py [--async] COMMAND\n"
    "  summary PERIOD [APP]\n"
    "  receipt PERIOD APP REQUEST_ID REVISION NODE_ID\n"
    "  reconcile PERIOD APP REQUEST_ID REVISION NODE_ID BILL_ID BILLED [PROVIDER_REQUEST_ID]\n"
    "  import PERIOD APP BATCH_ID (JSON array on stdin, 1-200 bills, up to 512 KiB)\n"
    "  batch PERIOD APP BATCH_ID\n"
    "  resolve PERIOD APP BATCH_ID BILL_ID accept|reject NOTE\n"
    "Set DSH_APP_URL and DSH_ACCOUNTING_SESSION. BILLED is an integer in millionths of CNY."
)
Result = ModelCostRow | ModelCostSummary | ModelBillBatch
Command = Callable[[Client | AsyncDshClient], Result | Awaitable[Result]]


class CommandError(Exception):
    """Carries a fixed CLI error category."""


def count(value: str, minimum: int = 0) -> int:
    if not value.isascii() or not value.isdecimal():
        raise CommandError("INVALID_USAGE")
    digits = value.lstrip("0") or "0"
    if len(digits) > 16:
        raise CommandError("INVALID_USAGE")
    number = int(digits)
    if not minimum <= number < 2**53:
        raise CommandError("INVALID_USAGE")
    return number


def unique_fields(pairs: list[tuple[str, object]]) -> dict[str, object]:
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise CommandError("INVALID_INPUT")
    return fields


def parse_command(args: list[str]) -> Command:
    match args:
        case ["summary", period]:
            return lambda client: client.summarize_model_costs(period)
        case ["summary", period, app]:
            return lambda client: client.summarize_model_costs(period, app=app)
        case ["import", period, app, batch_id]:
            try:
                limit = 512 * 1024
                data = sys.stdin.buffer.read(limit + 1)
                if len(data) > limit:
                    raise CommandError("INVALID_INPUT")
                items = json.loads(data.decode("utf-8"), object_pairs_hook=unique_fields)
            except (OSError, ValueError, RecursionError):
                raise CommandError("INVALID_INPUT") from None
            if not isinstance(items, list):
                raise CommandError("INVALID_INPUT")
            return lambda client: client.import_model_bills(period, app, batch_id, items)
        case ["batch", period, app, batch_id]:
            return lambda client: client.read_model_bill_batch(period, app, batch_id)
        case ["resolve", period, app, batch_id, bill_id, ("accept" | "reject") as decision, note]:
            return lambda client: client.resolve_model_difference(period, app, batch_id, bill_id, decision, note)
        case [op, period, app, request_id, revision, node_id, *bill] if op in ("receipt", "reconcile"):
            ref: ModelCostRef = {
                "app": app, "requestId": request_id, "revision": count(revision, 1), "nodeId": node_id,
            }
            if op == "receipt" and not bill:
                return lambda client: client.read_model_cost_receipt(period, ref)
            if op == "reconcile" and len(bill) in (2, 3):
                billed = count(bill[1])
                provider_id = bill[2] if len(bill) == 3 else None
                return lambda client: client.reconcile_model_cost(
                    period, ref, bill[0], billed, provider_request_id=provider_id,
                )
    raise CommandError("INVALID_USAGE")


async def sdk_result(result: Result | Awaitable[Result]) -> Result:
    return await result if isawaitable(result) else result


async def run(command: Command, use_async: bool) -> Result:
    url, session = os.environ.get("DSH_APP_URL"), os.environ.get("DSH_ACCOUNTING_SESSION")
    if not url or not session:
        raise CommandError("MISSING_CONFIGURATION")
    try:
        client = (AsyncDshClient if use_async else Client)(url, session)
    except ValueError:
        raise CommandError("INVALID_CONFIGURATION") from None
    if isinstance(client, AsyncDshClient):
        async with client:
            return await sdk_result(command(client))
    return await sdk_result(command(client))


def main() -> int:
    args = sys.argv[1:]
    use_async = args[:1] == ["--async"]
    try:
        command = parse_command(args[1:] if use_async else args)
        result = asyncio.run(run(command, use_async), debug=False)
    except CommandError as error:
        category = error.args[0]
    except ClientError as error:
        category = error.code
        if error.status is None and category == "INVALID_INPUT":
            print(category, USAGE, sep="\n", file=sys.stderr)
            return 1
    except KeyboardInterrupt:
        category = "INTERRUPTED"
    except Exception:
        category = "REQUEST_FAILED"
    else:
        try:
            print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False), flush=True)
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
