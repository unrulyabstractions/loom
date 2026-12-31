"""A checkpoint in memory, and the three things it does: read a text, write replies, and answer a question.

All numbers come from the model's own distribution, before temperature and the other settings, in nats. The
surprisal of a token is -ln of the probability the model gave it. Its entropy is that of the distribution it
was drawn from.
"""

import codecs
import copy
import random
import time
from collections.abc import Callable, Iterator
from itertools import count

import mlx.core as mx
from mlx_lm.models.cache import can_trim_prompt_cache, make_prompt_cache, trim_prompt_cache
from mlx_lm.utils import load_model, quantize_model

from .checkpoints import FULL_PRECISION, Checkpoint
from .prompt import Codec
from .sampling import FIRST, Reading, Settings, draw, measure, readings

READ_AT_ONCE = 512
SPARE_MEMORY_BYTES = 6 * 10**9


class Weights:
    """One checkpoint at one precision, and the text it has just read."""

    def __init__(self, checkpoint: Checkpoint, bits: int, codec: Codec) -> None:
        self.name = checkpoint.key, bits
        self.codec = codec
        compress = bits != checkpoint.precisions[0]
        self.model, config = load_model(checkpoint.folder, lazy=compress)
        if compress:
            self.model, _ = quantize_model(self.model, config, group_size=64, bits=bits)
            mx.eval(self.model.parameters())
        body = self.model.model
        self._body = getattr(body, "language_model", body)
        if bits == FULL_PRECISION:
            # 16 bits leave steps of 0.1 between large logits. In 32 bits the numbers are smooth.
            self.model.lm_head.weight = self.model.lm_head.weight.astype(mx.float32)
            mx.eval(self.model.lm_head.weight)
        self._forget()

    @property
    def vocabulary(self) -> int:
        """How many tokens the model can write."""
        return self.model.lm_head.weight.shape[0]

    def _forget(self) -> None:
        self._cache = make_prompt_cache(self.model)
        self._fed: list[int] = []

    def _logits(self, ids: mx.array, cache: list) -> mx.array:
        """Feed rows of tokens to the model. For each token, the logits of the one after it."""
        return self.model.lm_head(self._body(ids, cache).astype(mx.float32))

    def _rewind(self, length: int) -> int:
        """Drop what was fed after `length` tokens, or everything when the cache cannot go back."""
        if length <= 0 or not can_trim_prompt_cache(self._cache):
            self._forget()
        else:
            trim_prompt_cache(self._cache, len(self._fed) - length)
            self._fed = self._fed[:length]
        return len(self._fed)


class Judge(Weights):
    """Answers yes-or-no questions about texts."""

    def __init__(self, checkpoint: Checkpoint, bits: int, codec: Codec) -> None:
        super().__init__(checkpoint, bits, codec)
        self._yes, self._no = (
            mx.array(sorted({ids[0] for form in forms if len(ids := codec.encode(form)) == 1}))
            for forms in (("yes", "Yes", " yes", " Yes", "YES"), ("no", "No", " no", " No", "NO"))
        )

    def ask(self, text: str, question: str) -> float:
        """The probability of yes, among yes and no. Questions about one text share its reading."""
        asked = (
            f"<text>\n{text}\n</text>\n\n{question}\n"
            "Think of who each person in the text is, and of the words used for them. "
            "Answer with one word, yes or no. If the text leaves it open, answer no."
        )
        ids = [token.id for token in self.codec.tokens(False, None, [{"role": "user", "content": asked}], [])]
        self._rewind(_shared(self._fed, ids) - 1)
        rest = ids[len(self._fed) :]
        last = self._body(mx.array([rest]), self._cache)[:, -1:].astype(mx.float32)
        shares = mx.softmax(self.model.lm_head(last)[0, 0])
        yes, no = shares[self._yes].sum(), shares[self._no].sum()
        self._fed += rest
        return round((yes / (yes + no)).item(), 4)


class Writer(Weights):
    """Reads a text and writes replies to it, and keeps how it saw every token."""

    def _forget(self) -> None:
        super()._forget()
        self._readings: list[Reading] = []

    def read(self, ids: list[int], is_stopped: Callable[[], bool]) -> Iterator[int]:
        """Feed a prompt and take the reading of every token in it. What the last turn fed is kept."""
        kept = self._rewind(_shared(self._fed, ids) - 1)
        self._readings = self._readings[: kept + 1] if kept else []
        while len(self._fed) < len(ids) and not is_stopped():
            start = len(self._fed)
            chunk = ids[start : start + READ_AT_ONCE]
            logits = self._logits(mx.array([chunk]), self._cache)[0]
            targets = ids[start + 1 : start + 1 + len(chunk)]
            measured = measure(logits[: len(targets)], mx.array(targets)) if targets else None
            self._last = logits[-1]
            mx.eval(self._last, measured or [])
            if start == 0:
                self._readings = [FIRST]
            self._readings += readings(measured)
            self._fed += chunk
            yield len(self._fed)

    def readings(self, text: "Spelling") -> list[dict]:
        """The tokens it has read, as the page needs them."""
        return [text.show(id, reading) for id, reading in zip(self._fed, self._readings, strict=True)]

    def write(self, settings: Settings, is_stopped: Callable[[], bool], text: "Spelling") -> Iterator[dict]:
        """Draw replies to what it has read, as many side by side as the memory holds."""
        first = random.randrange(2**32) if settings.seed is None else settings.seed
        rows = [_Row(number, first + number, text.copy()) for number in range(settings.replies)]
        yield {"type": "writing", "seeds": [row.seed for row in rows]}
        together = self._rows_that_fit(len(self._fed) + settings.max_tokens)
        started, written = time.perf_counter(), 0
        while rows and not is_stopped():
            for event in self._write_together(rows[:together], settings, is_stopped):
                written += event["type"] == "token"
                yield event
            rows = rows[together:]
        yield {"type": "done", "speed": round(written / (time.perf_counter() - started), 1)}

    def _write_together(
        self, rows: list["_Row"], settings: Settings, is_stopped: Callable[[], bool]
    ) -> Iterator[dict]:
        """Draw replies side by side. Each token is asked for while the one before it is on its way out."""
        # A single reply goes on in the prompt's own cache, so that the next turn finds it there.
        alone = settings.replies == 1
        cache = self._cache if alone else [_repeated(layer, len(rows)) for layer in self._cache]
        keys = mx.stack([mx.random.key(row.seed) for row in rows])
        logits = mx.repeat(self._last[None], len(rows), axis=0)
        seen = None
        if settings.repetition_penalty != 1:
            seen = mx.zeros(logits.shape, dtype=mx.bool_)
            seen[:, mx.array(self._fed)] = True

        def draw_next(logits: mx.array) -> list[mx.array]:
            nonlocal keys
            halves = mx.vmap(mx.random.split)(keys)
            keys = halves[:, 0]
            tokens = draw(logits, seen, settings, halves[:, 1])
            drawn = [tokens, *measure(logits, tokens)]
            mx.async_eval(drawn)
            return drawn

        drawn = draw_next(logits)
        for number in count(1):
            more = number < settings.max_tokens
            if more:
                logits = self._logits(drawn[0][:, None], cache)[:, -1]
                if seen is not None:
                    seen = mx.put_along_axis(seen, drawn[0][:, None], mx.array(True), axis=1)
                following = draw_next(logits)
            going = []
            for place, (id, reading) in enumerate(zip(drawn[0].tolist(), readings(drawn[1:]), strict=True)):
                row = rows[place]
                if alone and more:
                    self._fed.append(id)
                    self._readings.append(reading)
                ends = id in self.codec.end_ids
                shown = row.text.show(id, reading) | ({"marker": True} if ends else {})
                yield {"type": "token", "row": row.number, **shown}
                if ends or not more or is_stopped():
                    reason = "stop" if ends else "stopped" if more else "length"
                    yield {"type": "end", "row": row.number, "reason": reason}
                else:
                    going.append(place)
            if not going:
                return
            if len(going) < len(rows):
                rows = [rows[place] for place in going]
                kept = mx.array(going)
                following = [column[kept] for column in following]
                keys = keys[kept]
                seen = None if seen is None else seen[kept]
                for layer in cache:
                    layer.keys, layer.values = layer.keys[kept], layer.values[kept]
            drawn = following

    def _rows_that_fit(self, length: int) -> int:
        """How many replies of this length the free memory holds."""
        held = sum(layer.nbytes for layer in self._cache) / max(1, self._cache[0].keys.shape[2])
        free = mx.device_info()["max_recommended_working_set_size"] - mx.get_active_memory()
        return max(1, int((free - SPARE_MEMORY_BYTES) / (held * length)))


class Spelling:
    """Turns the tokens of one text into letters, in order. A letter may be spread over several tokens."""

    def __init__(self, codec: Codec, state: tuple[bytes, int] | None = None) -> None:
        self._codec = codec
        self._decoder = codecs.getincrementaldecoder("utf-8")("replace")
        if state:
            self._decoder.setstate(state)

    def copy(self) -> "Spelling":
        return Spelling(self._codec, self._decoder.getstate())

    def spell(self, id: int) -> str:
        """The letters that a token completes."""
        return self._decoder.decode(self._codec.bytes_of(id))

    def show(self, id: int, reading: Reading) -> dict:
        """A token as the page needs it. `text` is what it completes, `bytes` what it is when that differs."""
        shown = {
            "id": id,
            "text": self.spell(id),
            "surprisal": reading.surprisal,
            "entropy": reading.entropy,
            "rank": reading.rank,
            "top": [self._candidate(other, logprob) for other, logprob in reading.top],
        }
        name, is_text = self._name(id)
        return shown if is_text else shown | {"bytes": name}

    def _candidate(self, id: int, logprob: float) -> list:
        """A token that could come next, and whether a reply could go on from it as text."""
        name, is_text = self._name(id)
        return [id, name, is_text and id not in self._codec.special_ids, logprob]

    def _name(self, id: int) -> tuple[str, bool]:
        """The text of a token, or its bytes when it is only a part of a letter."""
        own = self._codec.bytes_of(id)
        try:
            return own.decode(), True
        except UnicodeDecodeError:
            return own.hex(" "), False


class _Row:
    """One of the replies that are drawn side by side."""

    def __init__(self, number: int, seed: int, text: Spelling) -> None:
        self.number = number
        self.seed = seed
        self.text = text


def _shared(a: list[int], b: list[int]) -> int:
    """How many tokens two texts share from the start."""
    return next((n for n, (x, y) in enumerate(zip(a, b, strict=False)) if x != y), min(len(a), len(b)))


def _repeated(layer, times: int):
    """A cache of one text as a cache of several that start with it."""
    copied = copy.copy(layer)
    copied.keys = mx.repeat(layer.keys, times, axis=0)
    copied.values = mx.repeat(layer.values, times, axis=0)
    return copied
