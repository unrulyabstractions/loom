"""How a token is drawn, and how a model's opinion of a token is measured."""

from dataclasses import dataclass

import mlx.core as mx

SMALLEST = 2.0**-33
ALTERNATIVES = 10
CONTEXT = 65_536
MOST_REPLIES = 50


@dataclass(frozen=True)
class Settings:
    """How replies are drawn. The defaults draw from the model's full distribution."""

    temperature: float = 1.0
    top_p: float = 1.0
    top_k: int = 0
    min_p: float = 0.0
    repetition_penalty: float = 1.0
    max_tokens: int = 512
    seed: int | None = None
    replies: int = 1

    def __post_init__(self) -> None:
        limits = {
            "temperature": (0, 5),
            "top_p": (0, 1),
            "top_k": (0, 100_000),
            "min_p": (0, 1),
            "repetition_penalty": (0.5, 3),
            "max_tokens": (0, CONTEXT),
            "replies": (1, MOST_REPLIES),
        }
        for name, (low, high) in limits.items():
            value = getattr(self, name)
            if isinstance(value, bool) or not isinstance(value, int | float) or not low <= value <= high:
                raise ValueError(f"{name.replace('_', ' ')} must be between {low} and {high:,}")
        whole = [self.top_k, self.max_tokens, self.replies] + ([] if self.seed is None else [self.seed])
        if not all(isinstance(value, int) for value in whole):
            raise ValueError("top k, max tokens, replies and seed must be whole numbers")
        if self.seed is not None and not 0 <= self.seed < 2**63:
            raise ValueError("the seed must be between 0 and 2^63")


@dataclass(frozen=True)
class Reading:
    """How the model saw one token: what it gave the token, and what else it had in mind."""

    surprisal: float | None
    entropy: float | None
    rank: int | None
    top: list[tuple[int, float]]


FIRST = Reading(None, None, None, [])
"""The first token of a text has no numbers, because nothing comes before it."""


def draw(logits: mx.array, seen: mx.array | None, settings: Settings, keys: mx.array) -> mx.array:
    """One token per row, each with a key of its own.

    The settings apply in the usual order: penalty, temperature, top k, top p, min p.
    """
    if seen is not None:
        penalty = settings.repetition_penalty
        logits = mx.where(seen, mx.where(logits > 0, logits / penalty, logits * penalty), logits)
    if settings.temperature == 0:
        return mx.argmax(logits, axis=-1)
    logits = logits / settings.temperature
    noise = mx.vmap(lambda key: _gumbel(logits.shape[1:], key))(keys)
    if settings.top_k == 0 and settings.top_p == 1 and settings.min_p == 0:
        return mx.argmax(logits + noise, axis=-1)
    order = mx.argsort(-logits, axis=-1)
    ranked = mx.take_along_axis(logits, order, axis=-1)
    places = mx.arange(ranked.shape[-1])
    if settings.top_k:
        ranked = mx.where(places < settings.top_k, ranked, -mx.inf)
    shares = mx.softmax(ranked, axis=-1)
    before = mx.cumsum(shares, axis=-1) - shares
    keep = (before < settings.top_p) & (shares >= settings.min_p * shares[:, :1]) | (places == 0)
    chosen = mx.argmax(mx.where(keep, ranked, -mx.inf) + noise, axis=-1, keepdims=True)
    return mx.take_along_axis(order, chosen, axis=-1)[:, 0]


def _gumbel(shape: tuple[int, ...], key: mx.array) -> mx.array:
    """Noise that makes the largest logit a fair draw.

    MLX has its own, but it takes large values from uniform numbers just below 1. There 32-bit numbers are
    coarse, so it never exceeds 16.6 and tokens below about one in ten million are never drawn. Close to 0 the
    numbers are fine enough, so large values come from there.
    """
    uniform = mx.maximum(mx.random.uniform(shape=shape, key=key), SMALLEST)
    return -mx.log(-mx.log1p(-uniform))


def measure(logits: mx.array, targets: mx.array) -> tuple[mx.array, ...]:
    """For each row: the surprisal, entropy and rank of its target, and the likeliest tokens."""
    logprobs = logits - mx.logsumexp(logits, axis=-1, keepdims=True)
    own = mx.take_along_axis(logprobs, targets[:, None], axis=-1)
    entropy = -(mx.exp(logprobs) * logprobs).sum(axis=-1)
    rank = (logprobs > own).sum(axis=-1) + 1
    count = min(ALTERNATIVES, logits.shape[-1])
    top = mx.argpartition(-logprobs, count - 1, axis=-1)[:, :count]
    values = mx.take_along_axis(logprobs, top, axis=-1)
    order = mx.argsort(-values, axis=-1)
    return (
        -own[:, 0],
        entropy,
        rank,
        mx.take_along_axis(top, order, axis=-1),
        mx.take_along_axis(values, order, axis=-1),
    )


def readings(measured: tuple[mx.array, ...] | None) -> list[Reading]:
    if measured is None:
        return []
    surprisals, entropies, ranks, tops, values = (column.tolist() for column in measured)
    return [
        Reading(
            round(abs(surprisal), 5),
            round(abs(entropy), 5),
            rank,
            [(id, round(value, 4)) for id, value in zip(top, logprobs, strict=True)],
        )
        for surprisal, entropy, rank, top, logprobs in zip(
            surprisals, entropies, ranks, tops, values, strict=True
        )
    ]
