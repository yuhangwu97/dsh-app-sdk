"""Exercise the repository's loopback support demo with the installed client."""

import os
from uuid import uuid4

from dsh_app_sdk import Client, ClientError


def main() -> None:
    client = Client(
        os.getenv("DSH_APP_URL", "http://127.0.0.1:8787"),
        os.getenv("DSH_APP_SESSION", "demo-session"),
    )
    order = "Check order A41"
    direct = client.run(order)
    assert direct["receipts"] == ["lookup_order"]
    assert "A41" in direct["text"]

    passages = client.search("returns", limit=1)
    assert len(passages) == 1 and "7 days" in passages[0]["text"]
    answer = client.ask("returns", "How long do I have to return an order?")
    assert "7 days" in answer["answer"]
    assert answer["citations"] == [{"id": "returns#p1", "revision": "1"}]

    team = client.team(order)
    assert team["receipts"] == ["delegate"]
    assert team["text"] == direct["text"]

    thread = uuid4().hex
    for text in ("Remember order A41", "When was it delivered?"):
        progress: list[str] = []
        reply = client.chat(thread, text, on_status=progress.append)
        assert progress[0] == "processing"
        assert reply["text"] == team["text"] and reply["receipts"] == ["delegate"]

    # The same follow-up is missing an order ID in a fresh thread.
    try:
        client.chat(uuid4().hex, "When was it delivered?")
    except ClientError as exc:
        assert (exc.status, exc.code) == (400, "INVALID_INPUT")
    else:
        raise AssertionError("Expected the demo to reject a follow-up without an order ID")
    print("Python OK: run, search, ask, team, two SSE chat turns, separate thread rejected")


if __name__ == "__main__":
    main()
