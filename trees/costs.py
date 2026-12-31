"""What a paid service has cost, and the most it may cost."""

import json
import secrets
import threading
from pathlib import Path


class LimitError(ValueError):
    """The next request could pass the limit. The message is for the page."""


class Ledger:
    """A file with the cost of every request. The limit holds over all that it lists.

    A request is written down before it is sent, at the most it can cost, and again when its cost is known. So
    requests side by side stay within the limit together, and one that was cut off still counts.
    """

    def __init__(self, path: Path, limit_usd: float) -> None:
        self._path = path
        self._limit = limit_usd
        self._lock = threading.Lock()

    @property
    def spent_usd(self) -> float:
        if not self._path.exists():
            return 0.0
        costs = {}
        for number, line in enumerate(self._path.read_text().splitlines()):
            entry = json.loads(line)
            costs[entry.get("id", number)] = entry["usd"]
        return sum(costs.values())

    def hold(self, model: str, most_usd: float) -> str:
        """Set money aside before a request. The answer names the request."""
        with self._lock:
            if self.spent_usd + most_usd > self._limit:
                raise LimitError(f"this could pass the limit of ${self._limit:.2f}")
            request = secrets.token_hex(6)
            self._write({"id": request, "model": model, "usd": most_usd})
            return request

    def settle(self, request: str, model: str, usd: float) -> None:
        """Write down what a request cost in the end."""
        with self._lock:
            self._write({"id": request, "model": model, "usd": usd})

    def _write(self, entry: dict) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        with self._path.open("a") as lines:
            lines.write(json.dumps(entry) + "\n")
