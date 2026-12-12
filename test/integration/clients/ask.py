"""Python SSE probe for the synthetic gateway in live-clients.mjs."""
import json
import os

from dsh_app_sdk import Client

client = Client(os.environ["DSH_APP_URL"], os.environ["DSH_APP_SESSION"])
events = []
answer = client.ask(
    "实验报告 提交地点", "实验报告的提交地点是哪个教室？请回答完整编号。", on_status=events.append
)
if not events or events[0] != "processing":
    raise RuntimeError("Expected SSE progress")
print(json.dumps(answer))
