"""Start node examples/app-server.mjs from the repository root first."""

import argparse
import asyncio

from dsh_app_sdk import AppEvent, AppOutcome, AsyncDshClient, Client, ClientError

URL = "http://127.0.0.1:4319"
SESSION = "demo"
QUESTION = "How long do I have to return an order?"


def show(event: AppEvent) -> None:
    print(event["type"])


async def run_async(json_only: bool) -> AppOutcome:
    async def on_event(event: AppEvent) -> None:
        show(event)

    async with AsyncDshClient(URL, SESSION) as client:
        return await client.run_app(QUESTION, on_event=None if json_only else on_event)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--async", dest="use_async", action="store_true")
    parser.add_argument("--json", action="store_true", help="request only the final JSON result")
    args = parser.parse_args()
    try:
        if args.use_async:
            result = asyncio.run(run_async(args.json))
        else:
            result = Client(URL, SESSION).run_app(QUESTION, on_event=None if args.json else show)
    except ClientError as exc:
        raise SystemExit(str(exc)) from None
    if result["status"] == "pending_approval":
        print(result["runId"], result["approval"]["message"])
    else:
        print(result["text"], result["citations"], result["receipts"])


if __name__ == "__main__":
    main()
