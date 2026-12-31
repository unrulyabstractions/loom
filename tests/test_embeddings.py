import json

import httpx
import numpy as np
import pytest

from trees import embeddings
from trees.costs import Ledger, LimitError
from trees.embeddings import Embedder, EmbeddingError, project

VECTORS = {"a": [3.0, 0.0, 0.0], "b": [0.0, 2.0, 0.0], "c": [0.0, 1.0, 1.0]}


@pytest.fixture
def openai(tmp_path, monkeypatch):
    """An embedder whose requests stay here, and the texts of every request."""
    monkeypatch.setenv("OPENAI_API_KEY", "test")
    requests = []

    def answer(request):
        texts = json.loads(request.content)["input"]
        requests.append(texts)
        rows = [{"index": n, "embedding": VECTORS[text]} for n, text in enumerate(texts)]
        return httpx.Response(200, json={"data": rows[::-1], "usage": {"total_tokens": 10 * len(texts)}})

    return Embedder(tmp_path / "embeddings", httpx.MockTransport(answer)), requests


def test_no_text_is_paid_for_twice(openai):
    embedder, requests = openai
    vectors = embedder.embed(["a", "b", "a"])
    assert vectors.tolist() == [[1, 0, 0], [0, 1, 0], [1, 0, 0]]
    embedder.embed(["b", "c"])
    assert requests == [["a", "b"], ["c"]]
    assert embedder.known(["a", "c"]) and not embedder.known(["d"])
    assert embedder.ledger.spent_usd == pytest.approx(30 * embeddings.USD_PER_TOKEN)


def test_the_limit_stops_a_request_before_it_is_sent(openai, monkeypatch, tmp_path):
    embedder, requests = openai
    monkeypatch.setattr(embedder, "ledger", Ledger(tmp_path / "costs.jsonl", 1e-9))
    with pytest.raises(LimitError):
        embedder.embed(["a"])
    assert requests == []


@pytest.mark.parametrize(("error", "is_billed"), [(httpx.ConnectError, False), (httpx.ReadError, True)])
def test_an_answer_that_may_have_been_billed_counts(tmp_path, monkeypatch, error, is_billed):
    monkeypatch.setenv("OPENAI_API_KEY", "test")

    def broken(request):
        raise error("no answer")

    embedder = Embedder(tmp_path / "embeddings", httpx.MockTransport(broken))
    with pytest.raises(EmbeddingError):
        embedder.embed(["a"])
    assert (embedder.ledger.spent_usd > 0) == is_billed


def test_places_keep_the_distances_of_points_on_a_plane():
    angles = np.array([0.1, 0.9, 2.0, 4.0])
    points = np.stack([np.cos(angles), np.sin(angles), 0 * angles], axis=1)
    found = project(points)
    places = np.array(found["places"])
    apart = lambda rows: np.linalg.norm(rows[:, None] - rows[None], axis=-1)  # noqa: E731
    assert np.allclose(apart(places), apart(points), atol=1e-4)
    assert sum(found["shares"]) == pytest.approx(1, abs=1e-6)
    assert found["nearest"][0][0] == 1


def test_the_key_never_reaches_an_error_message(tmp_path, monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "secret\nkey")
    with pytest.raises(embeddings.EmbeddingError) as error:
        embeddings.Embedder(tmp_path).embed(["a"])
    assert "secret" not in str(error.value)
