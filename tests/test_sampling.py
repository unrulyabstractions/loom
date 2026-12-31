import math

import mlx.core as mx
import numpy as np
import pytest

from trees.sampling import Settings, draw, measure

SHARES = np.array([0.45, 0.25, 0.15, 0.1, 0.05])
ROWS = 100


def frequencies(shares, settings, draws=20_000, seen=None):
    logits = mx.broadcast_to(mx.array(np.log(shares).astype(np.float32)), (ROWS, len(shares)))
    seen = None if seen is None else mx.broadcast_to(mx.array(seen), logits.shape)
    counts = np.zeros(len(shares))
    for number in range(draws // ROWS):
        tokens = draw(logits, seen, settings, mx.random.split(mx.random.key(number), ROWS))
        counts += np.bincount(np.array(tokens), minlength=len(shares))
    return counts / counts.sum()


def kept(shares, keep):
    return np.where(keep, shares, 0) / shares[keep].sum()


@pytest.mark.parametrize(
    ("settings", "expected"),
    [
        (Settings(), SHARES),
        (Settings(temperature=0.5), SHARES**2 / (SHARES**2).sum()),
        (Settings(temperature=0), np.array([1, 0, 0, 0, 0])),
        (Settings(top_k=2), kept(SHARES, np.array([1, 1, 0, 0, 0], bool))),
        (Settings(top_p=0.8), kept(SHARES, np.array([1, 1, 1, 0, 0], bool))),
        (Settings(min_p=0.3), kept(SHARES, np.array([1, 1, 1, 0, 0], bool))),
    ],
)
def test_tokens_are_drawn_as_often_as_the_settings_say(settings, expected):
    assert np.abs(frequencies(SHARES, settings) - expected).max() < 0.015


def test_very_unlikely_tokens_are_drawn_too():
    """Together they have one chance in a hundred, but each has only one in ten million."""
    shares = np.full(100_000, 0.01 / 99_999)
    shares[0] = 0.99
    assert 1 - frequencies(shares, Settings(), draws=10_000)[0] == pytest.approx(0.01, abs=0.004)
    shares = np.full(100_000, 0.002 / 99_999)
    shares[0] = 0.998
    assert 1 - frequencies(shares, Settings(), draws=20_000)[0] == pytest.approx(0.002, abs=0.0013)


def test_a_penalty_lowers_tokens_that_were_seen():
    plain = frequencies(SHARES, Settings())
    lowered = frequencies(SHARES, Settings(repetition_penalty=1.5), seen=[True] + [False] * 4)
    assert lowered[0] < plain[0] - 0.05


def test_the_same_key_draws_the_same_token():
    logits = mx.random.normal((1, 1000), key=mx.random.key(0))
    keys = mx.random.split(mx.random.key(5), 1)
    first, second = (draw(logits, None, Settings(), keys).item() for _ in range(2))
    assert first == second


def test_measures_follow_their_definitions():
    logits = mx.array(np.log([SHARES, SHARES]).astype(np.float32)) + 3
    surprisal, entropy, rank, top, values = measure(logits, mx.array([0, 3]))
    assert surprisal.tolist() == pytest.approx([-math.log(0.45), -math.log(0.1)], abs=1e-5)
    assert entropy.tolist() == pytest.approx([-(SHARES * np.log(SHARES)).sum()] * 2, abs=1e-5)
    assert rank.tolist() == [1, 4]
    assert top.tolist()[0] == [0, 1, 2, 3, 4]
    assert np.exp(values.tolist()[0]) == pytest.approx(SHARES, abs=1e-5)


@pytest.mark.parametrize(
    "wrong",
    [{"temperature": -1}, {"top_p": 2}, {"replies": 0}, {"top_k": 1.5}, {"seed": -1}, {"max_tokens": True}],
)
def test_settings_out_of_range_are_refused(wrong):
    with pytest.raises(ValueError, match="must be"):
        Settings(**wrong)
