"""Texts as points: OpenAI's embedding of each, and the two directions in which they differ most.

Texts go to OpenAI only when the page asks for a map. Vectors are kept on disk, so no text is paid for twice.
"""

import hashlib
import os
import threading
from collections.abc import Iterator
from pathlib import Path

import httpx
import numpy as np

from .costs import Ledger

URL = "https://api.openai.com/v1/embeddings"
MODEL = "text-embedding-3-small"
USD_PER_TOKEN = 0.02 / 1e6
LIMIT_USD = 1.0
INPUTS_PER_REQUEST = 2048
BYTES_PER_REQUEST = 300_000
TIMEOUT_S = 60


class EmbeddingError(ValueError):
    """The texts were not embedded. The message is for the page."""


class LostAnswerError(EmbeddingError):
    """The answer was lost on its way, and may have been billed."""


class Embedder:
    """OpenAI's embeddings, with a dollar limit over all that this folder ever spent."""

    def __init__(self, folder: Path, transport: httpx.BaseTransport | None = None) -> None:
        self._folder = folder
        self.ledger = Ledger(folder / "costs.jsonl", LIMIT_USD)
        self._http = httpx.Client(timeout=TIMEOUT_S, transport=transport)
        self._lock = threading.Lock()

    def known(self, texts: list[str]) -> bool:
        """Whether every text was embedded before, so that asking again costs nothing."""
        return all(self._path(text).exists() for text in set(texts))

    def embed(self, texts: list[str]) -> np.ndarray:
        """One unit vector per text."""
        with self._lock:
            missing = [text for text in dict.fromkeys(texts) if not self._path(text).exists()]
            for batch in _batches(missing):
                for text, vector in zip(batch, self._ask(batch), strict=True):
                    np.save(self._path(text), vector)
            vectors = np.stack([np.load(self._path(text)) for text in texts])
        return vectors / np.linalg.norm(vectors, axis=1, keepdims=True)

    def _ask(self, texts: list[str]) -> np.ndarray:
        # A token is at least one byte, so this is more than the texts can cost.
        most = sum(len(text.encode()) for text in texts) * USD_PER_TOKEN
        request = self.ledger.hold(MODEL, most)
        cost = 0.0
        try:
            answer = self._request(texts)
            cost = answer["usage"]["total_tokens"] * USD_PER_TOKEN
        except LostAnswerError:
            cost = most
            raise
        finally:
            self.ledger.settle(request, MODEL, cost)
        rows = sorted(answer["data"], key=lambda row: row["index"])
        return np.array([row["embedding"] for row in rows], dtype=np.float32)

    def _request(self, texts: list[str]) -> dict:
        key = os.environ.get("OPENAI_API_KEY", "").strip()
        if not key:
            raise EmbeddingError("OPENAI_API_KEY is not set. Set it, and start the app again")
        try:
            response = self._http.post(
                URL, headers={"Authorization": f"Bearer {key}"}, json={"model": MODEL, "input": texts}
            )
        except httpx.ConnectError as error:
            raise EmbeddingError("OpenAI cannot be reached") from error
        except httpx.TransportError as error:
            raise LostAnswerError("The connection to OpenAI broke") from error
        if response.is_error:
            raise EmbeddingError(f"OpenAI refused: {_complaint(response)}")
        return response.json()

    def _path(self, text: str) -> Path:
        return self._folder / f"{hashlib.sha256(f'{MODEL}\n{text}'.encode()).hexdigest()}.npy"


def project(vectors: np.ndarray) -> dict[str, object]:
    """The first two principal components, the share of the variance on each, and each point's nearest one."""
    centred = vectors.astype(np.float64) - vectors.mean(axis=0)
    left, sizes, _ = np.linalg.svd(centred, full_matrices=False)
    places = np.zeros((len(vectors), 2))
    kept = min(2, len(sizes))
    places[:, :kept] = left[:, :kept] * sizes[:kept]
    # The sign of a component is arbitrary. Fixing it keeps the map from flipping when a text is added.
    places *= np.where(np.take_along_axis(places, abs(places).argmax(axis=0)[None], axis=0) < 0, -1, 1)
    variance = sizes**2
    shares = variance[:kept] / variance.sum() if variance.sum() > 1e-12 else np.zeros(kept)
    cosines = vectors @ vectors.T
    np.fill_diagonal(cosines, -np.inf)
    nearest = cosines.argmax(axis=1)
    return {
        "places": places.round(5).tolist(),
        "shares": [*shares.round(4).tolist(), 0, 0][:2],
        "nearest": [
            [int(other), round(float(cosines[row, other]), 4)] if len(vectors) > 1 else None
            for row, other in enumerate(nearest)
        ],
    }


def _batches(texts: list[str]) -> Iterator[list[str]]:
    batch, size = [], 0
    for text in texts:
        length = len(text.encode())
        if batch and (len(batch) == INPUTS_PER_REQUEST or size + length > BYTES_PER_REQUEST):
            yield batch
            batch, size = [], 0
        batch.append(text)
        size += length
    if batch:
        yield batch


def _complaint(response: httpx.Response) -> str:
    try:
        return response.json()["error"]["message"]
    except (ValueError, KeyError, TypeError):
        return f"status {response.status_code}"
