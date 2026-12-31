"""The checkpoints that this Mac can run, and their files in the Hugging Face cache."""

import json
import subprocess
import sys
import threading
import tomllib
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path

from huggingface_hub import snapshot_download
from huggingface_hub.constants import HF_HUB_CACHE
from huggingface_hub.errors import LocalEntryNotFoundError

CATALOGUE = Path(__file__).parent / "checkpoints.toml"
FILES = ("*.json", "*.jinja", "*.safetensors")
FULL_PRECISION = 16


@dataclass(frozen=True)
class Checkpoint:
    """One checkpoint. `precisions` are the bits per weight it can run at, the published ones first."""

    key: str
    family: str
    stage: str
    repo: str
    revision: str
    precisions: tuple[int, ...]
    size: int

    @property
    def folder(self) -> Path:
        """Where the pinned revision is on disk. It may still miss files: see `is_ready`."""
        return self._folder if self.is_ready else self._find()

    @cached_property
    def _folder(self) -> Path:
        return self._find()

    def _find(self) -> Path:
        return Path(
            snapshot_download(
                self.repo, revision=self.revision, allow_patterns=list(FILES), local_files_only=True
            )
        )

    @property
    def is_ready(self) -> bool:
        """Whether every weight file is on disk. A stopped download leaves only some of them."""
        return self.key in _ready or self._looks_ready()

    def _looks_ready(self) -> bool:
        try:
            folder = self._find()
            weights = json.loads((folder / "model.safetensors.index.json").read_text())["weight_map"]
        except (LocalEntryNotFoundError, FileNotFoundError):
            return False
        if all((folder / name).exists() for name in {"tokenizer.json", *weights.values()}):
            _ready.add(self.key)
            return True
        return False


_ready: set[str] = set()


@dataclass(frozen=True)
class Catalogue:
    """Every checkpoint on offer, the one that judges, and whose chat template each one uses."""

    checkpoints: dict[str, Checkpoint]
    templates: dict[str, Checkpoint]
    judge: Checkpoint
    judge_bits: int


def read_catalogue(path: Path = CATALOGUE) -> Catalogue:
    listed = tomllib.loads(path.read_text())
    checkpoints, templates = {}, {}
    for family in listed["families"]:
        stages = [
            Checkpoint(
                key=f"{family['key']}/{stage['key']}",
                family=family["name"],
                stage=stage["name"],
                repo=stage["repo"],
                revision=stage["revision"],
                precisions=tuple(family["bits"]),
                size=family["size"],
            )
            for stage in family["stages"]
        ]
        checkpoints |= {stage.key: stage for stage in stages}
        templates |= {stage.key: stages[-1] for stage in stages}
    judge = listed["judge"]
    return Catalogue(checkpoints, templates, checkpoints[judge["model"]], judge["bits"])


class Downloads:
    """Downloads that run beside the app. A stopped one goes on from where it was."""

    def __init__(self) -> None:
        self._running: dict[str, subprocess.Popen] = {}
        self._failed: dict[str, str] = {}
        self._lock = threading.Lock()

    def start(self, model: Checkpoint) -> None:
        with self._lock:
            if self._is_running(model):
                return
            self._failed.pop(model.key, None)
            process = subprocess.Popen(
                [Path(sys.executable).parent / "hf", "download", model.repo, "--revision", model.revision]
                + [part for pattern in FILES for part in ("--include", pattern)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
            )
            self._running[model.key] = process
        threading.Thread(target=self._watch, args=(model.key, process), daemon=True).start()

    def stop(self, model: Checkpoint) -> None:
        with self._lock:
            process = self._running.pop(model.key, None)
        if process:
            process.terminate()

    def stop_all(self) -> None:
        for process in list(self._running.values()):
            process.terminate()

    def state(self, model: Checkpoint) -> dict[str, object]:
        """What the page shows of a checkpoint that is not on disk."""
        running = self._is_running(model)
        return {
            "downloading": running,
            "got": min(_bytes_on_disk(model), model.size) if running else 0,
            "problem": self._failed.get(model.key),
        }

    def _is_running(self, model: Checkpoint) -> bool:
        process = self._running.get(model.key)
        return process is not None and process.poll() is None

    def _watch(self, key: str, process: subprocess.Popen) -> None:
        _, complaint = process.communicate()
        with self._lock:
            if process.returncode and self._running.get(key) is process:
                self._failed[key] = (complaint.strip().splitlines() or ["the download stopped"])[-1]


def _bytes_on_disk(model: Checkpoint) -> int:
    """What has arrived so far. Unfinished files may be reserved in full, so only written blocks count."""
    blobs = Path(HF_HUB_CACHE) / f"models--{model.repo.replace('/', '--')}" / "blobs"
    total = 0
    for path in blobs.glob("*"):
        try:
            total += path.stat().st_blocks * 512
        except FileNotFoundError:
            continue
    return total
