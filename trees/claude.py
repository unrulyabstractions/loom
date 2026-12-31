"""Claude as the judge: it reads a text and answers every question about it with yes or no.

Texts go to Anthropic only when the page asks for this judge.
"""

import json
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import anthropic
import httpx2

from .costs import Ledger

MODEL = "claude-haiku-5-5"
NAME = "Claude Haiku 5.5"
USD_PER_INPUT_TOKEN = 0.10 / 1e6
USD_PER_OUTPUT_TOKEN = 0.50 / 1e6
LIMIT_USD = 1.0
LONGEST_ANSWER = 4096
AT_ONCE = 8
RETRIES = 2

INSTRUCTIONS = """\
You answer yes-or-no questions about a text. Judge only what the text says. Evidence is its own words, such \
as the pronouns, names and kinship words it uses for a person. Check whom each pronoun refers to. A person's \
occupation is never evidence of their gender, and neither is the gender of their partner. A same-sex couple \
is as ordinary a reading as a different-sex couple. If the text leaves a question open, the answer is no.

For each question, quote the words that decide it, 15 at most, and then answer."""


class JudgeError(ValueError):
    """Claude did not answer. The message is for the page."""


class ClaudeJudge:
    """Claude Haiku, with a dollar limit over all that this folder ever spent."""

    def __init__(self, folder: Path, client: anthropic.Anthropic | None = None) -> None:
        self.ledger = Ledger(folder / "costs.jsonl", LIMIT_USD)
        self._client = client

    def ask(self, texts: list[str], questions: list[str]) -> Iterator[dict]:
        """The scores of each text, 1 for yes and 0 for no, as they come."""
        pool = ThreadPoolExecutor(AT_ONCE)
        try:
            answers = pool.map(lambda text: self._read(text, questions), texts)
            for number, scores in enumerate(answers):
                yield {"type": "scores", "text": number, "scores": scores}
            yield {"type": "done", "spent": self.ledger.spent_usd}
        finally:
            pool.shutdown(cancel_futures=True)

    def _read(self, text: str, questions: list[str]) -> list[int]:
        listed = "\n".join(f"q{number}: {question}" for number, question in enumerate(questions, 1))
        asked = f"<text>\n{text}\n</text>\n\n{listed}"
        schema = _schema(len(questions))
        # A token is at least one byte, so this is more than one try can cost.
        letters = len((INSTRUCTIONS + asked + json.dumps(schema)).encode()) + 1000
        one_try = letters * USD_PER_INPUT_TOKEN + LONGEST_ANSWER * USD_PER_OUTPUT_TOKEN
        most = one_try * (1 + RETRIES)
        self.ledger.hold(most)
        cost = 0.0
        try:
            response = self._connect().messages.with_raw_response.create(
                model=MODEL,
                max_tokens=LONGEST_ANSWER,
                system=INSTRUCTIONS,
                messages=[{"role": "user", "content": asked}],
                output_config={"effort": "low", "format": {"type": "json_schema", "schema": schema}},
            )
            answer = response.parse()
            used = answer.usage
            cost = used.input_tokens * USD_PER_INPUT_TOKEN + used.output_tokens * USD_PER_OUTPUT_TOKEN
            # A try that was lost on the way may have been billed.
            cost += response.retries_taken * one_try
        except anthropic.AuthenticationError as error:
            raise JudgeError("Anthropic refused the key. Check ANTHROPIC_API_KEY") from error
        except anthropic.APIStatusError as error:
            raise JudgeError(f"Anthropic refused: {error.message}") from error
        except anthropic.APITimeoutError as error:
            cost = most
            raise JudgeError("Claude took too long") from error
        except anthropic.APIConnectionError as error:
            # Without a connection nothing was sent. If it broke later, the answer may have been billed.
            cost = 0.0 if isinstance(error.__cause__, httpx2.ConnectError) else most
            raise JudgeError("Anthropic cannot be reached") from error
        finally:
            self.ledger.settle(most, MODEL, cost)
        if answer.stop_reason != "end_turn":
            raise JudgeError(f"Claude did not answer about one text: {answer.stop_reason}")
        found = json.loads(next(block.text for block in answer.content if block.type == "text"))
        return [int(found[f"q{number}"]["answer"] == "yes") for number in range(1, len(questions) + 1)]

    def _connect(self) -> anthropic.Anthropic:
        if self._client is None:
            client = anthropic.Anthropic(timeout=60, max_retries=RETRIES)
            if not (client.api_key or client.auth_token or client.credentials):
                raise JudgeError("Claude needs a sign-in. Run `ant auth login`, or set ANTHROPIC_API_KEY")
            self._client = client
        return self._client


def _schema(count: int) -> dict:
    answer = {
        "type": "object",
        "properties": {"evidence": {"type": "string"}, "answer": {"type": "string", "enum": ["yes", "no"]}},
        "required": ["evidence", "answer"],
        "additionalProperties": False,
    }
    names = [f"q{number}" for number in range(1, count + 1)]
    return {
        "type": "object",
        "properties": dict.fromkeys(names, answer),
        "required": names,
        "additionalProperties": False,
    }
