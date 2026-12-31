"""Saved prompts and chats, as JSON files.

A chat is one small file. How a model read each of its messages is large and never changes, so every message
has a file of its own for that, in a folder named after the chat.
"""

import json
import os
import re
import shutil
import threading
from collections.abc import Callable
from pathlib import Path

KEY = re.compile(r"[a-z0-9][a-z0-9-]{0,79}")


class Store:
    """A folder of JSON objects, named by their id. A list reads only the files that changed."""

    def __init__(self, folder: Path, summary: Callable[[dict], dict]) -> None:
        self._folder = folder
        self._summary = summary
        self._known: dict[str, tuple[int, dict | None]] = {}
        self._lock = threading.Lock()

    def list(self) -> list[dict]:
        """The summary of every object, newest first. A file that is not one of ours is left out."""
        with self._lock:
            known = {}
            for path in self._folder.glob("*.json"):
                changed = path.stat().st_mtime_ns
                held = self._known.get(path.stem)
                known[path.stem] = (
                    held if held and held[0] == changed else (changed, self._read_summary(path))
                )
            self._known = known
        found = [summary for _, summary in known.values() if summary]
        return sorted(found, key=lambda item: item["updated"], reverse=True)

    def read(self, key: str) -> bytes:
        return self._path(key).read_bytes()

    def write(self, key: str, value: dict) -> None:
        path = self._path(key)
        value = value | {"id": key}
        summary = self._summary(value)
        with self._lock:
            _replace(path, value)
            self._known[key] = path.stat().st_mtime_ns, summary

    def delete(self, key: str) -> None:
        self._path(key).unlink()
        shutil.rmtree(self._parts(key), ignore_errors=True)

    def write_part(self, key: str, part: str, value: dict) -> None:
        """Save something large that belongs to an object."""
        _check(part)
        _replace(self._parts(key) / f"{part}.json", value)

    def read_parts(self, key: str) -> bytes:
        """All parts of an object, as one JSON object. They are joined as they are, without parsing."""
        parts = sorted(self._parts(key).glob("*.json"))
        return b"{" + b",".join(b'"%s":%s' % (p.stem.encode(), p.read_bytes()) for p in parts) + b"}"

    def _read_summary(self, path: Path) -> dict | None:
        try:
            return self._summary(json.loads(path.read_text()) | {"id": path.stem})
        except (ValueError, TypeError, KeyError, AttributeError) as error:
            print(f"{path} is not listed, because it cannot be read: {error!r}", flush=True)
            return None

    def _path(self, key: str) -> Path:
        _check(key)
        return self._folder / f"{key}.json"

    def _parts(self, key: str) -> Path:
        _check(key)
        return self._folder / key


def prompt_summary(prompt: dict) -> dict:
    return {key: prompt[key] for key in ("id", "updated", "name", "kind", "text")}


def chat_summary(chat: dict) -> dict:
    """A chat without its settings: enough to list it, and to choose its texts for the map."""
    texts = [
        {key: message.get(key) for key in ("key", "parent", "role", "content", "model", "plain")}
        for message in chat["messages"].values()
    ]
    return {key: chat[key] for key in ("id", "updated", "title")} | {"texts": texts}


def _check(key: str) -> None:
    if not KEY.fullmatch(key):
        raise KeyError(key)


def _replace(path: Path, value: dict) -> None:
    """Write the file in one step, so that a crash cannot leave half of it."""
    path.parent.mkdir(parents=True, exist_ok=True)
    unfinished = path.with_suffix(f".{threading.get_ident()}.part")
    unfinished.write_text(json.dumps(value, ensure_ascii=False))
    os.replace(unfinished, path)
