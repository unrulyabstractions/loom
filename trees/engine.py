"""One queue of work for the models on this Mac.

MLX stays on one thread, because its arrays belong to the thread that made them.
"""

import gc
import hashlib
import queue
import threading
import traceback
from collections.abc import Iterator
from dataclasses import dataclass, field

import mlx.core as mx
from mlx_lm.generate import wired_limit

from .checkpoints import Catalogue, Checkpoint
from .prompt import Codec
from .sampling import CONTEXT, Settings
from .weights import Judge, Spelling, Writer

FREED_MEMORY_BYTES = 10**9


@dataclass(frozen=True)
class Request:
    """A conversation to read and answer. The reply already starts with `reply`, and then with `start`.

    `bits` is the precision of the weights. With no messages, the model is only loaded.
    """

    model: Checkpoint
    bits: int
    plain: bool = False
    system: str | None = None
    messages: tuple[dict[str, str], ...] = ()
    reply: tuple[int, ...] = ()
    start: str = ""
    settings: Settings = Settings()


@dataclass(frozen=True)
class Questions:
    """Texts to judge, and what to ask about each of them."""

    texts: tuple[str, ...]
    questions: tuple[str, ...]


@dataclass
class Run:
    """A piece of work on its way through the engine."""

    work: Request | Questions
    _events: queue.Queue = field(default_factory=queue.Queue)
    _stopped: threading.Event = field(default_factory=threading.Event)

    def events(self) -> Iterator[dict]:
        while (event := self._events.get()) is not None:
            yield event

    def stop(self) -> None:
        self._stopped.set()

    def is_stopped(self) -> bool:
        return self._stopped.is_set()


class Engine:
    """Holds the model that writes and the model that judges, and runs one piece of work at a time."""

    def __init__(self, catalogue: Catalogue) -> None:
        self._catalogue = catalogue
        self._writer: Writer | None = None
        self._judge: Judge | None = None
        self._codecs: dict[str, Codec] = {}
        self._same: dict[str, Codec] = {}
        self._codec_lock = threading.Lock()
        self._runs: queue.Queue[Run] = queue.Queue()
        threading.Thread(target=self._work, daemon=True).start()

    @property
    def loaded(self) -> tuple[str, int] | None:
        writer = self._writer
        return writer and writer.name

    def submit(self, work: Request | Questions) -> Run:
        run = Run(work)
        self._runs.put(run)
        return run

    def codec(self, model: Checkpoint) -> Codec:
        """The tokenizer and template of a checkpoint. Stages with the same files share one."""
        with self._codec_lock:
            if model.key not in self._codecs:
                own = model.folder
                has_template = (own / "chat_template.jinja").exists()
                template = own if has_template else self._catalogue.templates[model.key].folder
                files = hashlib.sha256()
                for path in Codec.files(own, template):
                    files.update(hashlib.sha256(path.read_bytes()).digest())
                same = files.hexdigest()
                if same not in self._same:
                    self._same[same] = Codec(own, template)
                self._codecs[model.key] = self._same[same]
            return self._codecs[model.key]

    def _work(self) -> None:
        mx.set_cache_limit(FREED_MEMORY_BYTES)
        while True:
            run = self._runs.get()
            try:
                events = self._answer(run) if isinstance(run.work, Request) else self._ask(run)
                for event in events:
                    run._events.put(event)
            except Exception as error:
                traceback.print_exc()
                self._writer = self._judge = None
                _free_memory()
                run._events.put({"type": "error", "message": str(error) or type(error).__name__})
            run._events.put(None)

    def _answer(self, run: Run) -> Iterator[dict]:
        request = run.work
        if run.is_stopped():
            return
        if self.loaded != (request.model.key, request.bits):
            yield {"type": "loading"}
            self._writer = None  # two at once might not fit
            _free_memory()
            self._writer = Writer(request.model, request.bits, self.codec(request.model))
        yield {"type": "loaded"}
        if not request.messages:
            return
        writer, codec = self._writer, self._writer.codec
        reply = [*request.reply, *codec.encode(request.start)]
        tokens = codec.tokens(request.plain, request.system, list(request.messages), reply)
        ids = [token.id for token in tokens]
        _check(ids, request.settings.max_tokens, writer.vocabulary)
        with wired_limit(writer.model):
            for done in writer.read(ids, run.is_stopped):
                yield {"type": "reading", "done": done, "total": len(ids)}
            if run.is_stopped():
                return
            text = Spelling(codec)
            shown = [
                read | {"message": token.message} | ({"marker": True} if token.marker else {})
                for token, read in zip(tokens, writer.readings(text), strict=True)
            ]
            yield {"type": "prompt", "tokens": shown}
            if request.settings.max_tokens:
                yield from writer.write(request.settings, run.is_stopped, text)
            else:
                yield {"type": "done"}

    def _ask(self, run: Run) -> Iterator[dict]:
        if not self._judge:
            yield {"type": "loading"}
            judge, bits = self._catalogue.judge, self._catalogue.judge_bits
            self._judge = Judge(judge, bits, self.codec(judge))
        with wired_limit(self._judge.model):
            for number, text in enumerate(run.work.texts):
                if run.is_stopped():
                    return
                scores = [self._judge.ask(text, question) for question in run.work.questions]
                yield {"type": "scores", "text": number, "scores": scores}
        yield {"type": "done"}


def _check(ids: list[int], more: int, vocabulary: int) -> None:
    if not ids:
        raise ValueError("there is no text for the model to read")
    if max(ids) >= vocabulary:
        raise ValueError("this text spells a picture or sound token, which the model cannot write or score")
    if len(ids) + more > CONTEXT:
        raise ValueError(
            f"this is {len(ids):,} tokens, and with {more:,} more it passes the model's limit of {CONTEXT:,}"
        )


def _free_memory() -> None:
    gc.collect()
    mx.clear_cache()
