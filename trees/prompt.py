"""How a conversation becomes the tokens that a model reads.

Two formats exist. "chat" is the checkpoint's own chat template. "plain" joins the texts with nothing between
them, which is how the study asks for its stories and what a base model was trained on.
"""

import hashlib
import json
from dataclasses import dataclass
from itertools import accumulate
from pathlib import Path

from jinja2.sandbox import ImmutableSandboxedEnvironment
from tokenizers import Tokenizer

SYSTEM = -1

Piece = tuple[str, int, bool]
"""A stretch of the rendered conversation: its text, whose it is, and whether the template wrote it."""


@dataclass(frozen=True)
class Token:
    """One token of the prompt. `message` says whose it is, and `marker` that the template wrote it."""

    id: int
    message: int
    marker: bool


class Codec:
    """The tokenizer and the chat template of a checkpoint. A base model borrows its family's template."""

    @staticmethod
    def files(folder: Path, template_folder: Path) -> list[Path]:
        """Every file that a codec reads."""
        own = [folder / name for name in ("tokenizer.json", "generation_config.json")]
        borrowed = ("chat_template.jinja", "tokenizer_config.json", "generation_config.json")
        return own + [template_folder / name for name in borrowed]

    def __init__(self, folder: Path, template_folder: Path) -> None:
        self._tokenizer = Tokenizer.from_file(str(folder / "tokenizer.json"))
        self._bytes = _token_bytes(self._tokenizer)
        environment = ImmutableSandboxedEnvironment(trim_blocks=True, lstrip_blocks=True)
        environment.globals["raise_exception"] = _refuse
        self._template = environment.from_string((template_folder / "chat_template.jinja").read_text())
        self._start = _read(template_folder / "tokenizer_config.json").get("bos_token") or ""
        self._end = _read(template_folder / "tokenizer_config.json").get("eos_token") or ""
        configs = [_read(place / "generation_config.json") for place in (folder, template_folder)]
        self.end_ids = frozenset({*_end_tokens(configs), self._reply_end()})
        self.sampling = {key: configs[1][key] for key in ("temperature", "top_p") if key in configs[1]}
        self.default_system = self._default_system()
        added = self._tokenizer.get_added_tokens_decoder()
        self.special_ids = frozenset(added)
        special = {token.content for token in added.values()}
        words = self._tokenizer.get_vocab(with_added_tokens=False).items()
        words = sorted(item for item in words if item[0] not in special)
        self.alphabet = hashlib.sha256(json.dumps(words).encode()).hexdigest()[:12]
        """Names the vocabulary. Texts of checkpoints that share it can hang on one tree."""

    def bytes_of(self, token: int) -> bytes:
        return self._bytes.get(token, b"")

    def encode(self, text: str) -> list[int]:
        return self._tokenizer.encode(text, add_special_tokens=False).ids

    def tokens(
        self, plain: bool, system: str | None, messages: list[dict[str, str]], reply: list[int]
    ) -> list[Token]:
        """The conversation up to and including the start of a reply, which may be empty."""
        if plain:
            start = [Token(id, 0, True) for id in self._tokenizer.encode("").ids]
            pieces = [(message["content"], index, False) for index, message in enumerate(messages)]
        else:
            start, pieces = [], self._chat_pieces(system, messages)
        return start + self._tokenize(pieces) + [Token(id, len(messages), False) for id in reply]

    def _default_system(self) -> str:
        """The system prompt that the template adds when a conversation has none."""
        question, mark = {"role": "user", "content": "x"}, "\ue000"
        before, after = self._render([{"role": "system", "content": mark}, question]).split(mark)
        alone = self._render([question])
        if alone.startswith(before) and alone.endswith(after):
            return alone[len(before) : len(alone) - len(after)]
        return ""

    def _reply_end(self) -> int:
        """The token that the template writes after a reply. A model that learned it stops there."""
        roles = ("user", "assistant", "user")
        pieces = self._chat_pieces(None, [{"role": role, "content": "x"} for role in roles])
        return self.encode(pieces[4][0])[0]

    def _chat_pieces(self, system: str | None, messages: list[dict[str, str]]) -> list[Piece]:
        """The rendered conversation, cut where the template ends and a message starts.

        The cuts come from a conversation of placeholders. The pieces must add up to the real one.
        """
        given = ([] if system is None else [{"role": "system", "content": system}]) + messages
        first = 0 if system is None else SYSTEM
        marks = [f"\ue000{number}\ue001" for number in range(len(given))]
        rest = self._render([{**m, "content": mark} for m, mark in zip(given, marks, strict=True)])
        pieces = []
        for number, (message, mark) in enumerate(zip(given, marks, strict=True)):
            before, rest = rest.split(mark)
            pieces += [(before, number + first, True), (message["content"], number + first, False)]
        pieces.append((rest, len(messages), True))
        if "".join(text for text, _, _ in pieces) != self._render(given):
            raise ValueError("this chat template changes the messages, so their tokens cannot be told apart")
        return pieces

    def _tokenize(self, pieces: list[Piece]) -> list[Token]:
        """Tokenize the whole text at once, as the model expects. A token that crosses a cut is content."""
        ids = self.encode("".join(text for text, _, _ in pieces))
        if self._tokenizer.normalizer:
            normalize = self._tokenizer.normalizer.normalize_str
            pieces = [(normalize(text), message, marker) for text, message, marker in pieces]
        ends = list(accumulate(len(text.encode()) for text, _, _ in pieces))
        if sum(len(self.bytes_of(id)) for id in ids) != (ends or [0])[-1]:
            raise ValueError("the tokenizer changed this text, so its tokens cannot be matched to it")
        tokens, start, piece = [], 0, 0
        for id in ids:
            end = start + len(self.bytes_of(id))
            while ends[piece] <= start:
                piece += 1
            last = piece
            while ends[last] < end:
                last += 1
            covered = pieces[piece : last + 1]
            _, message, marker = next((p for p in covered if p[0] and not p[2]), covered[0])
            tokens.append(Token(id, message, marker))
            start = end
        return tokens

    def _render(self, messages: list[dict[str, str]]) -> str:
        return self._template.render(
            messages=messages,
            tools=None,
            add_generation_prompt=True,
            bos_token=self._start,
            eos_token=self._end,
        )


def _end_tokens(configs: list[dict]) -> set[int]:
    """Every end-of-text and end-of-turn token that the checkpoint declares."""
    declared = [config.get("eos_token_id", []) for config in configs]
    return {id for ids in declared for id in ([ids] if isinstance(ids, int) else ids)}


def _refuse(message: str) -> None:
    raise ValueError(message)


def _read(path: Path) -> dict:
    return json.loads(path.read_text())


def _token_bytes(tokenizer: Tokenizer) -> dict[int, bytes]:
    """The bytes that each token stands for. The vocabulary spells them with one printable letter per byte."""
    letters = _letters()
    added = {id: token.content.encode() for id, token in tokenizer.get_added_tokens_decoder().items()}
    vocabulary = tokenizer.get_vocab(with_added_tokens=True)
    return added | {
        id: bytes(letters[letter] for letter in token) for token, id in vocabulary.items() if id not in added
    }


def _letters() -> dict[str, int]:
    """GPT-2's alphabet: printable bytes stand for themselves, the others for letters from U+0100 on."""
    printable = [*range(ord("!"), ord("~") + 1), *range(ord("¡"), ord("¬") + 1), *range(ord("®"), 256)]
    others = [byte for byte in range(256) if byte not in printable]
    return {chr(b): b for b in printable} | {chr(256 + n): b for n, b in enumerate(others)}
