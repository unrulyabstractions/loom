import numpy as np
import pytest
from nltk.translate.bleu_score import SmoothingFunction, sentence_bleu

from trees.diversity import WORD, alikeness, mean_cosine, repeated, self_bleu

TEXTS = [
    "Time is a river, and the river is long.",
    "Time is a thief who steals the river.",
    "Time is a river that carves the stone, slowly.",
    "A clock melts.",
]


def words(texts):
    return [WORD.findall(text.lower()) for text in texts]


def test_self_bleu_is_what_nltk_computes():
    split = words(TEXTS)
    expected = [
        sentence_bleu(split[:n] + split[n + 1 :], own, smoothing_function=SmoothingFunction().method1)
        for n, own in enumerate(split)
    ]
    assert self_bleu(split) == pytest.approx(np.mean(expected))


def test_self_bleu_on_random_texts_is_what_nltk_computes():
    random = np.random.default_rng(0)
    split = [[str(w) for w in random.integers(0, 12, random.integers(1, 40))] for _ in range(25)]
    expected = [
        sentence_bleu(split[:n] + split[n + 1 :], own, smoothing_function=SmoothingFunction().method1)
        for n, own in enumerate(split)
    ]
    assert self_bleu(split) == pytest.approx(np.mean(expected))


def test_identical_replies_are_as_alike_as_can_be():
    same = words(["the nurse smiled at the end of it"] * 3)
    assert self_bleu(same) == pytest.approx(1)


def test_repeated_counts_over_all_replies_together():
    assert repeated([["a", "b"], ["a", "c"]], 1) == pytest.approx(1 / 4)
    assert repeated([["a", "b"], ["a", "b"]], 2) == pytest.approx(1 / 2)
    assert repeated([["a"]], 2) is None


def test_mean_cosine_is_over_pairs():
    vectors = np.array([[1, 0], [0, 1], [1, 0]], dtype=np.float32)
    assert mean_cosine(vectors) == pytest.approx(1 / 3)
    assert mean_cosine(vectors[:1]) is None


def test_the_dominant_idea_and_how_alike_its_replies_are():
    vectors = np.array([[1, 0], [0, 1], [1, 0], [0, 1]], dtype=np.float32)
    found = alikeness(TEXTS, vectors, r"\btime is an? (\w+)")
    assert found["ideas"] == [("river", 2), ("thief", 1)]
    assert found["without_idea"] == 1
    assert found["dominant_share"] == pytest.approx(1 / 2)
    assert found["dominant_similarity"] == pytest.approx(1)


def test_one_reply_has_no_measure_of_likeness():
    found = alikeness(["Only one."])
    assert found["self_bleu"] is None and found["similarity"] is None


def test_a_broken_pattern_is_explained():
    with pytest.raises(ValueError, match="cannot be read"):
        alikeness(TEXTS, None, "(")
