"""Local DSH client. Import tools() and call() from your Python application."""

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def _request(*params, data=None):
    response = subprocess.run(
        ["node", "app.mjs", *params],
        cwd=ROOT,
        input=data,
        encoding="utf-8",
        stdout=subprocess.PIPE,
        check=True,
        timeout=90,
    )
    return json.loads(response.stdout)


def tools() -> list[dict]:
    return _request("tools")


def call(name: str, arguments: dict) -> dict:
    if not isinstance(arguments, dict):
        raise TypeError("Expected a JSON object")
    return _request("call", name, "-", data=json.dumps(arguments, allow_nan=False))


def main(params):
    if params in ([], ["tools"]):
        result = tools()
    elif len(params) in (2, 3) and params[0] == "call" and params[2:] in ([], ["args.json"]):
        arguments = json.loads((ROOT / "args.json").read_text(encoding="utf-8"))
        result = call(params[1], arguments)
    else:
        raise SystemExit("Use tools or call TOOL args.json")
    sys.stdout.buffer.write((json.dumps(result, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))


if __name__ == "__main__":
    main(sys.argv[1:])
