"""Ask a running DSH gateway for a cited answer."""

import os

from dsh_app_sdk import Client


def main() -> None:
    client = Client(os.environ["DSH_APP_URL"], os.environ["DSH_APP_SESSION"])
    answer = client.ask_question("How long do I have to return an order?")
    print(answer["answer"], answer["citations"])


if __name__ == "__main__":
    main()
