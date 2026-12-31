"""Claude as a judge, through Anthropic's own API."""

import json
from pathlib import Path

import anthropic
import httpx2

from .costs import Ledger
from .judging import (
    INSTRUCTIONS,
    LIMIT_USD,
    LONGEST_ANSWER,
    RETRIES,
    JudgeError,
    PaidJudge,
    read_scores,
    schema_of,
)

MODEL = "claude-haiku-5-5"


class ClaudeJudge(PaidJudge):
    """Claude Haiku."""

    name = "Claude Haiku 5.5"
    service = "Anthropic"
    usd_per_input_token = 0.10 / 1e6
    usd_per_output_token = 0.50 / 1e6
    tokens_per_question = 150

    def __init__(self, folder: Path, client: anthropic.Anthropic | None = None) -> None:
        super().__init__(Ledger(folder / "costs.jsonl", LIMIT_USD))
        self._client = client

    def _scores(self, asked: str, count: int) -> list[int]:
        schema = schema_of(count)
        one_try = self._most(INSTRUCTIONS + asked + json.dumps(schema))
        most = one_try * (1 + RETRIES)
        request = self.ledger.hold(MODEL, most)
        cost = 0.0
        try:
            response = self._connect().messages.with_raw_response.create(
                model=MODEL,
                max_tokens=LONGEST_ANSWER,
                system=INSTRUCTIONS,
                messages=[{"role": "user", "content": asked}],
                output_config={"effort": "medium", "format": {"type": "json_schema", "schema": schema}},
            )
            answer = response.parse()
            used = answer.usage
            cost = (
                used.input_tokens * self.usd_per_input_token + used.output_tokens * self.usd_per_output_token
            )
            # A try that was lost on the way may have been billed.
            cost += response.retries_taken * one_try
        except anthropic.AuthenticationError as error:
            raise JudgeError("Anthropic refused the key. Check ANTHROPIC_API_KEY") from error
        except anthropic.APIStatusError as error:
            # A refusal is free, but the tries before it may have been billed.
            cost = int(error.request.headers.get("x-stainless-retry-count", 0)) * one_try
            raise JudgeError(f"Anthropic refused: {error.message}") from error
        except anthropic.APITimeoutError as error:
            cost = most
            raise JudgeError("Claude took too long") from error
        except anthropic.APIConnectionError as error:
            # Without a connection nothing was sent. If it broke later, the answer may have been billed.
            cost = 0.0 if isinstance(error.__cause__, httpx2.ConnectError) else most
            raise JudgeError("Anthropic cannot be reached") from error
        finally:
            self.ledger.settle(request, MODEL, cost)
        if answer.stop_reason != "end_turn":
            raise JudgeError(f"Claude did not answer about one text: {answer.stop_reason}")
        return read_scores(next(block.text for block in answer.content if block.type == "text"), count)

    def _connect(self) -> anthropic.Anthropic:
        if self._client is None:
            client = anthropic.Anthropic(timeout=60, max_retries=RETRIES)
            if not (client.api_key or client.auth_token or client.credentials):
                raise JudgeError("Claude needs a sign-in. Run `ant auth login`, or set ANTHROPIC_API_KEY")
            self._client = client
        return self._client
