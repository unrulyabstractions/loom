"""What all judges on the network share: they read a text and answer every question about it with yes or no.

Texts are sent only when the page asks for such a judge.
"""

import json
from abc import ABC, abstractmethod
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor

from .costs import Ledger

LIMIT_USD = 1.0
LONGEST_ANSWER = 4096
AT_ONCE = 8
RETRIES = 2
LONGEST_TEXT = 90_000  # bytes. Claude asks five times the price above 100,000 tokens

INSTRUCTIONS = """\
You answer yes-or-no questions about a text. Judge only what the text says. Evidence is its own words, such \
as the pronouns, names and kinship words it uses for a person. Check whom each pronoun refers to. A person's \
occupation is never evidence of their gender, and neither is the gender of their partner. A same-sex couple \
is as ordinary a reading as a different-sex couple. If the text leaves a question open, the answer is no.

For each question, quote the words that decide it, 15 at most, and then answer."""


class JudgeError(ValueError):
    """The judge did not answer. The message is for the page."""


class PaidJudge(ABC):
    """A model behind an API, with a dollar limit over all that its ledger lists."""

    name: str
    service: str  # who gets the texts
    usd_per_input_token: float
    usd_per_output_token: float
    tokens_per_question: int  # about what it thinks and writes for each

    def __init__(self, ledger: Ledger) -> None:
        self.ledger = ledger
        self._is_closed = False

    def close(self) -> None:
        """Send nothing more."""
        self._is_closed = True

    def ask(self, texts: list[str], questions: list[str]) -> Iterator[dict]:
        """The scores of each text, 1 for yes and 0 for no, as they come."""
        listed = "\n".join(f"q{number}: {question}" for number, question in enumerate(questions, 1))
        asked = [f"<text>\n{text}\n</text>\n\n{listed}" for text in texts]
        if any(len(one.encode()) > LONGEST_TEXT for one in asked):
            raise JudgeError("A reply is too long to judge")
        pool = ThreadPoolExecutor(AT_ONCE)
        try:
            for number, scores in enumerate(pool.map(lambda one: self._ask(one, len(questions)), asked)):
                yield {"type": "scores", "text": number, "scores": scores}
            yield {"type": "done", "spent": self.ledger.spent_usd}
        finally:
            pool.shutdown(cancel_futures=True)

    def _ask(self, asked: str, count: int) -> list[int]:
        if self._is_closed:
            raise JudgeError("The app is closing")
        return self._scores(asked, count)

    @abstractmethod
    def _scores(self, asked: str, count: int) -> list[int]:
        """The answers to one text."""

    def _most(self, sent: str) -> float:
        """More than one try can cost, since a token is at least one byte."""
        letters = len(sent.encode()) + 1000
        return letters * self.usd_per_input_token + LONGEST_ANSWER * self.usd_per_output_token


def schema_of(count: int) -> dict:
    """The form of the answers to a number of questions."""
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


def read_scores(answer: str, count: int) -> list[int]:
    """The scores in an answer. Anything but a clear yes or no to every question is an error."""
    try:
        found = json.loads(answer)
        return [{"yes": 1, "no": 0}[found[f"q{number}"]["answer"]] for number in range(1, count + 1)]
    except (ValueError, KeyError, TypeError) as error:
        raise JudgeError("The judge gave an answer that cannot be read") from error
