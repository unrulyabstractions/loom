"""What a paid service has cost, and the most it may cost."""

import json
import threading
from pathlib import Path


class LimitError(ValueError):
    """The next request could pass the limit. The message is for the page."""


class Ledger:
    """A file with the cost of every request. The limit holds over all that it lists.

    Requests that run side by side each set aside the most they can cost. Together they stay within the limit.
    """

    def __init__(self, path: Path, limit_usd: float) -> None:
        self._path = path
        self._limit = limit_usd
        self._lock = threading.Lock()
        self._held = 0.0

    @property
    def spent_usd(self) -> float:
        if not self._path.exists():
            return 0.0
        return sum(json.loads(line)["usd"] for line in self._path.read_text().splitlines())

    def hold(self, most_usd: float) -> None:
        """Set money aside before a request."""
        with self._lock:
            if self.spent_usd + self._held + most_usd > self._limit:
                raise LimitError(f"this could pass the limit of ${self._limit:.2f}")
            self._held += most_usd

    def settle(self, held_usd: float, model: str, usd: float) -> None:
        """Release what was set aside, and write down what the request cost."""
        with self._lock:
            self._held -= held_usd
            if usd:
                self._path.parent.mkdir(parents=True, exist_ok=True)
                with self._path.open("a") as lines:
                    lines.write(json.dumps({"model": model, "usd": usd}) + "\n")
