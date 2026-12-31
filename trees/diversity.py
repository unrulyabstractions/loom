"""How alike a set of replies is.

The measures are those of "Is Convergence Inevitable?" (arXiv 2608.11426). In all of them, higher means more
alike. The paper leaves some choices open. Here a word is a run of letters or digits in lower case, and each
punctuation mark counts as one word too. Self-BLEU is BLEU-4 with a small count in place of zero matches, as
in Texygen.
"""

import math
import re
from collections import Counter

import numpy as np

WORD = re.compile(r"\w+(?:['’]\w+)*|[^\w\s]")
LONGEST = 4
IN_PLACE_OF_ZERO = 0.1
MOST_IDEAS = 12


def alikeness(texts: list[str], vectors: np.ndarray | None = None, pattern: str = "") -> dict[str, object]:
    """Every measure of one set of replies. The ones that compare meanings need the replies' vectors."""
    words = [WORD.findall(text.lower()) for text in texts]
    return {
        "count": len(texts),
        "repeated_1": repeated(words, 1),
        "repeated_2": repeated(words, 2),
        "self_bleu": self_bleu(words),
        "similarity": None if vectors is None else mean_cosine(vectors),
    } | _ideas(texts, vectors, pattern)


def repeated(texts: list[list[str]], length: int) -> float | None:
    """1 - distinct-n: the share of all n-grams, over all replies together, that repeat an earlier one."""
    grams = Counter(gram for words in texts for gram in _grams(words, length))
    total = sum(grams.values())
    return 1 - len(grams) / total if total else None


def self_bleu(texts: list[list[str]]) -> float | None:
    """The mean BLEU of each reply against all the others."""
    texts = [words for words in texts if words]
    if len(texts) < 2:
        return None
    logs = np.zeros(len(texts))
    for length in range(1, LONGEST + 1):
        counts = [Counter(_grams(words, length)) for words in texts]
        most = _two_largest(counts)
        for number, count in enumerate(counts):
            matched = 0
            for gram, times in count.items():
                first, owner, second = most[gram]
                matched += min(times, second if owner == number else first)
            if length == 1 and not matched:
                logs[number] = -math.inf
            logs[number] += math.log((matched or IN_PLACE_OF_ZERO) / max(1, count.total())) / LONGEST
    lengths = [len(words) for words in texts]
    for number, own in enumerate(lengths):
        others = lengths[:number] + lengths[number + 1 :]
        closest = min(others, key=lambda other: (abs(other - own), other))
        logs[number] += min(0, 1 - closest / own)
    return float(np.exp(logs).mean())


def mean_cosine(vectors: np.ndarray) -> float | None:
    """The mean cosine similarity over all pairs of unit vectors."""
    count = len(vectors)
    if count < 2:
        return None
    total = np.square(vectors.astype(np.float64).sum(axis=0)).sum()
    own = np.square(vectors.astype(np.float64)).sum()
    return float((total - own) / (count * (count - 1)))


def _ideas(texts: list[str], vectors: np.ndarray | None, pattern: str) -> dict[str, object]:
    """What a pattern finds first in each reply. The paper reads the vehicle of "time is a <vehicle>" so."""
    if not pattern:
        return {}
    try:
        found = [re.search(pattern, text, re.IGNORECASE) for text in texts]
    except re.error as error:
        raise ValueError(f"this pattern cannot be read: {error}") from error
    ideas = [match and (match[1] if match.re.groups else match[0]) for match in found]
    ideas = [idea and " ".join(idea.lower().split()) for idea in ideas]
    counts = Counter(idea for idea in ideas if idea)
    if not counts:
        return {"ideas": [], "without_idea": len(texts)}
    dominant, times = counts.most_common(1)[0]
    same = [number for number, idea in enumerate(ideas) if idea == dominant]
    return {
        "ideas": counts.most_common(MOST_IDEAS),
        "without_idea": len(texts) - counts.total(),
        "dominant_share": times / len(texts),
        "dominant_similarity": None if vectors is None else mean_cosine(vectors[same]),
    }


def _grams(words: list[str], length: int) -> list[tuple[str, ...]]:
    return list(zip(*(words[start:] for start in range(length)), strict=False))


def _two_largest(counts: list[Counter]) -> dict[tuple[str, ...], tuple[int, int, int]]:
    """For each n-gram: its largest count in any reply, whose that is, and the largest among the others."""
    most: dict[tuple[str, ...], tuple[int, int, int]] = {}
    for number, count in enumerate(counts):
        for gram, times in count.items():
            first, owner, second = most.get(gram, (0, -1, 0))
            if times > first:
                most[gram] = times, number, first
            elif times > second:
                most[gram] = first, owner, times
    return most
