"""Judges on OpenRouter: one key and one balance for the models of many companies."""

import json
import os
import time
import tomllib
from dataclasses import dataclass
from pathlib import Path

import httpx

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

URL = "https://openrouter.ai/api/v1/chat/completions"
JUDGES = Path(__file__).parent / "judges.toml"
TIMEOUT_S = 60
PAUSE_S = 2.0
REFUSALS = {
    401: "OpenRouter refused the key. Check OPENROUTER_API_KEY",
    402: "OpenRouter has no credit left. Add some at openrouter.ai/credits",
    403: "OpenRouter refused: the key has reached its limit, or the text was held back",
    404: "No provider on OpenRouter offers this judge at its price now",
}

FREE = {400, 429, 502, 503, *REFUSALS}  # no provider took the request


@dataclass(frozen=True)
class Reply:
    """What came of one request: an answer, or a problem that may pass."""

    usd: float
    answer: str = ""
    problem: str = ""
    may_pass: bool = False


class OpenRouterJudge(PaidJudge):
    """One model on OpenRouter. `effort` says how much it reasons before it answers."""

    service = "OpenRouter"

    def __init__(
        self,
        model: str,
        name: str,
        effort: str,
        input: float,
        output: float,
        tokens_per_question: int,
        ledger: Ledger,
        http: httpx.Client,
    ) -> None:
        super().__init__(ledger)
        self.model = model
        self.name = name
        self.effort = effort
        self.tokens_per_question = tokens_per_question
        self.usd_per_input_token = input / 1e6
        self.usd_per_output_token = output / 1e6
        self._price = {"prompt": input, "completion": output}
        self._http = http

    def _scores(self, asked: str, count: int) -> list[int]:
        body = {
            "model": self.model,
            "max_tokens": LONGEST_ANSWER,
            "messages": [{"role": "system", "content": INSTRUCTIONS}, {"role": "user", "content": asked}],
            "reasoning": {"effort": self.effort},
            "response_format": {
                "type": "json_schema",
                "json_schema": {"name": "answers", "strict": True, "schema": schema_of(count)},
            },
            # Only providers that take every setting, keep no texts, and stay within the price.
            "provider": {"require_parameters": True, "data_collection": "deny", "max_price": self._price},
        }
        one_try = self._most(json.dumps(body))
        most = one_try * (1 + RETRIES)
        request = self.ledger.hold(self.model, most)
        cost = 0.0
        try:
            for tries_left in range(RETRIES, -1, -1):
                reply = self._send(body, one_try)
                cost += reply.usd
                try:
                    if reply.problem:
                        raise JudgeError(reply.problem)
                    return read_scores(reply.answer, count)
                except JudgeError:
                    if not tries_left or (reply.problem and not reply.may_pass):
                        raise
                if reply.problem:
                    time.sleep(PAUSE_S * (1 + RETRIES - tries_left))
            raise AssertionError("the last try returns or raises")
        finally:
            self.ledger.settle(request, self.model, cost)

    def _send(self, body: dict, most: float) -> Reply:
        """One request. One whose cost is not known counts at the most it can cost."""
        key = os.environ.get("OPENROUTER_API_KEY", "").strip()
        if not key:
            raise JudgeError("OPENROUTER_API_KEY is not set. Set it, and start the app again")
        try:
            response = self._http.post(URL, headers={"Authorization": f"Bearer {key}"}, json=body)
            return _read(response, most)
        except httpx.ConnectError:
            return Reply(0.0, problem="OpenRouter cannot be reached", may_pass=True)
        except httpx.TransportError:
            return Reply(most, problem="The connection to OpenRouter broke", may_pass=True)
        except (ValueError, AttributeError, TypeError, KeyError, IndexError):
            return Reply(most, problem="OpenRouter gave an answer that cannot be read", may_pass=True)


def _read(response: httpx.Response, most: float) -> Reply:
    """What came back. An error can come inside an answer with status 200."""
    answer = response.json()
    choice = {} if response.is_error else (answer.get("choices") or [{}])[0]
    error = answer.get("error") or choice.get("error")
    usd = (answer.get("usage") or {}).get("cost")
    if not (response.is_error or error):
        return Reply(most if usd is None else usd, answer=choice["message"]["content"] or "")
    code = response.status_code if response.is_error else error.get("code")
    if usd is None:
        usd = 0.0 if code in FREE else most
    said = error.get("message") if isinstance(error, dict) else None
    problem = REFUSALS.get(code) or f"OpenRouter refused: {said or f'status {code}'}"
    may_pass = code not in REFUSALS and (not isinstance(code, int) or code in (408, 429) or code >= 500)
    return Reply(usd, problem=problem, may_pass=may_pass)


def read_judges(folder: Path, transport: httpx.BaseTransport | None = None) -> dict[str, OpenRouterJudge]:
    """The judges on offer, by their model. They share one limit and one client."""
    ledger = Ledger(folder / "costs.jsonl", LIMIT_USD)
    http = httpx.Client(timeout=TIMEOUT_S, transport=transport)
    listed = tomllib.loads(JUDGES.read_text())
    return {
        model: OpenRouterJudge(model, **offer, ledger=ledger, http=http) for model, offer in listed.items()
    }
