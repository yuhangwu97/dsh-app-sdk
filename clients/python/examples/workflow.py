"""Run against the loopback demo gateway started with --editing."""

import os
from uuid import uuid4

from dsh_app_sdk import Client, KnowledgeChange, Step, SyncReport, Workflow


def main() -> None:
    session = os.getenv("DSH_APP_SESSION", "demo-editor")
    if session != "demo-editor":
        raise ValueError("Use the local demo-editor session for this write example")
    client = Client(os.getenv("DSH_APP_URL", "http://127.0.0.1:8787"), session)
    key = "pyguide" + uuid4().hex
    changes: list[KnowledgeChange] = [
        {"op": "upsert", "id": key, "markdown": f"{key} Store receipts for 30 days."},
    ]
    revision: str | None = None

    def publish(_: SyncReport) -> SyncReport:
        nonlocal revision
        report = client.sync(changes, on_status=print)
        if report["created"] == 1:
            revision = report["results"][0]["revision"]
        return report

    def verify(report: SyncReport) -> SyncReport:
        hits = client.search(key, limit=1)
        if not hits or hits[0]["id"] != key + "#p1" or hits[0]["revision"] != report["results"][0]["revision"]:
            raise RuntimeError("Expected a matching document revision")
        return report

    flow = Workflow[SyncReport](
        Step("publish", publish, when=lambda preview: preview["created"] == 1),
        Step("verify", verify),
    )
    try:
        first = flow.run(client.sync(changes, dry_run=True))
        if first["dryRun"] or first["created"] != 1:
            raise RuntimeError("Expected a new document")
        again = flow.run(client.sync(changes, dry_run=True))
        if not again["dryRun"] or again["unchanged"] != 1 or again["results"][0]["revision"] != revision:
            raise RuntimeError("Expected an unchanged document")
    finally:
        if revision is not None:
            client.sync([{"op": "remove", "id": key, "expectedRevision": revision}])
    print("Python OK: preview, publish via SSE, skip unchanged write, verify revision, remove")


if __name__ == "__main__":
    main()
