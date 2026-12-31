"""The local web server of the page. It answers this computer only."""

import json
import mimetypes
from collections.abc import Callable, Iterator
from dataclasses import asdict
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from itertools import chain
from pathlib import Path
from urllib.parse import unquote, urlsplit

import numpy as np

from .checkpoints import Catalogue, Checkpoint, Downloads
from .diversity import alikeness
from .embeddings import MODEL, Embedder, project
from .engine import Engine, Questions, Request, Run
from .judging import PaidJudge
from .sampling import Settings
from .store import Store
from .weights import Spelling

PAGE = Path(__file__).parent / "page"
HOST = "127.0.0.1"
LARGEST_BODY = 200_000_000


class App:
    """What the page can ask for."""

    def __init__(
        self,
        catalogue: Catalogue,
        engine: Engine,
        embedder: Embedder,
        judges: dict[str, PaidJudge],
        prompts: Store,
        chats: Store,
    ) -> None:
        self.models = catalogue.checkpoints
        self.engine = engine
        self.embedder = embedder
        self.judges = judges
        self.downloads = Downloads()
        self.stores = {"prompts": prompts, "chats": chats}
        self._judge = catalogue.judge
        self._run: Run | None = None

    def state(self) -> dict:
        return {
            "loaded": self.engine.loaded,
            "models": [self._describe(model) for model in self.models.values()],
            "judges": [*(_offer(key, judge) for key, judge in self.judges.items()), self._own_judge()],
            "embedder": MODEL,
        }

    def _own_judge(self) -> dict:
        return {
            "key": "mac",
            "name": f"{self._judge.family} {self._judge.stage}",
            "service": None,
            "input": 0,
            "output": 0,
        }

    def _describe(self, model: Checkpoint) -> dict:
        shown = {
            "key": model.key,
            "family": model.family,
            "stage": model.stage,
            "repo": model.repo,
            "revision": model.revision,
            "precisions": model.precisions,
            "size": model.size,
            "ready": model.is_ready,
        }
        if not model.is_ready:
            return shown | self.downloads.state(model)
        codec = self.engine.codec(model)
        return shown | {
            "system": codec.default_system,
            "sampling": codec.sampling,
        }

    def tokens(self, body: dict) -> dict:
        """The tokens that a model would read, with those of its template. The model itself is not needed."""
        codec = self.engine.codec(self.models[body["model"]])
        plain = bool(body.get("plain"))
        read = codec.tokens(plain, None if plain else body.get("system"), body["messages"], [])
        text = Spelling(codec)
        return {"tokens": [asdict(token) | {"text": text.spell(token.id)} for token in read]}

    def map(self, body: dict) -> dict:
        """Embed texts and project them. The texts go to OpenAI, unless they are known already."""
        texts = body["texts"]
        if len(texts) < 2 or not all(isinstance(text, str) and text.strip() for text in texts):
            raise ValueError("a map needs at least two texts, and none of them empty")
        return project(self.embedder.embed(texts)) | {"spent": self.embedder.ledger.spent_usd}

    def diversity(self, body: dict) -> dict:
        """How alike the replies of each group are. Texts go to OpenAI only when `embed` asks for it."""
        groups = body["groups"]
        texts = list(dict.fromkeys(text for group in groups for text in group if text.strip()))
        vectors = None
        if texts and (body.get("embed") or self.embedder.known(texts)):
            vectors = dict(zip(texts, self.embedder.embed(texts), strict=True))
        found = []
        for group in groups:
            whole = vectors is not None and group and all(text in vectors for text in group)
            own = np.stack([vectors[text] for text in group]) if whole else None
            found.append(alikeness(group, own, body.get("pattern") or ""))
        return {"groups": found, "embedded": vectors is not None, "spent": self.embedder.ledger.spent_usd}

    def run(self, body: dict) -> Iterator[dict]:
        """Load a model, read a conversation, and answer it. The events are for the page as they come."""
        model = self.models[body["model"]]
        _need(model)
        plain = bool(body.get("plain"))
        return self._stream(
            Request(
                model=model,
                bits=body["bits"] if body["bits"] in model.precisions else model.precisions[0],
                plain=plain,
                system=None if plain else body.get("system"),
                messages=tuple({"role": m["role"], "content": m["content"]} for m in body["messages"]),
                reply=tuple(body.get("reply", ())),
                start=body.get("start", ""),
                settings=Settings(**body.get("settings", {})),
            )
        )

    def judge(self, body: dict) -> Iterator[dict]:
        """Every question about every text, answered by a judge on the network or by the model on this Mac."""
        if body["by"] != "mac":
            return self.judges[body["by"]].ask(body["texts"], body["questions"])
        _need(self._judge)
        return self._stream(Questions(tuple(body["texts"]), tuple(body["questions"])))

    def _stream(self, work: Request | Questions) -> Iterator[dict]:
        last = self._run
        if last and isinstance(last.work, Request) and not last.work.messages:
            last.stop()  # it only loads a model, and something else has come
        self._run = run = self.engine.submit(work)
        try:
            yield from run.events()
        finally:
            run.stop()

    def stop(self) -> None:
        if self._run:
            self._run.stop()


def _offer(key: str, judge: PaidJudge) -> dict:
    """A judge as the page lists it, with its prices in dollars per token."""
    prices = {"input": judge.usd_per_input_token, "output": judge.usd_per_output_token}
    answer = {"tokens": judge.tokens_per_question}
    return {"key": key, "name": judge.name, "service": judge.service} | prices | answer


def _need(model: Checkpoint) -> None:
    if not model.is_ready:
        raise ValueError(f"{model.repo} is not downloaded yet")


def make_server(app: App, port: int) -> ThreadingHTTPServer:
    class Handler(_Handler):
        pass

    Handler.app = app
    return _Server((HOST, port), Handler)


class _Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 128  # a page asks for all its parts at once, and several tabs may be open


class _Handler(BaseHTTPRequestHandler):
    app: App
    protocol_version = "HTTP/1.1"
    disable_nagle_algorithm = True

    def do_GET(self) -> None:
        self._answer(self._get)

    def do_POST(self) -> None:
        self._answer(self._post)

    def do_PUT(self) -> None:
        self._answer(self._put)

    def do_DELETE(self) -> None:
        self._answer(self._delete)

    def _get(self, path: list[str]) -> None:
        match path:
            case ["api", "state"]:
                self._json(self.app.state())
            case ["api", ("prompts" | "chats") as kind]:
                self._json(self.app.stores[kind].list())
            case ["api", ("prompts" | "chats") as kind, key]:
                self._send(self.app.stores[kind].read(key), "application/json")
            case ["api", "chats", key, "readings"]:
                self._send(self.app.stores["chats"].read_parts(key), "application/json")
            case ["api", *_]:
                raise KeyError("/".join(path))
            case _:
                self._file("/".join(path) or "index.html")

    def _post(self, path: list[str]) -> None:
        body = self._body()
        match path:
            case ["api", "run"]:
                self._stream(self.app.run(body))
            case ["api", "stop"]:
                self.app.stop()
                self._json({})
            case ["api", "tokens"]:
                self._json(self.app.tokens(body))
            case ["api", "judge"]:
                self._stream(self.app.judge(body))
            case ["api", "map"]:
                self._json(self.app.map(body))
            case ["api", "diversity"]:
                self._json(self.app.diversity(body))
            case ["api", "download"]:
                self.app.downloads.start(self.app.models[body["model"]])
                self._json({})
            case ["api", "download", "stop"]:
                self.app.downloads.stop(self.app.models[body["model"]])
                self._json({})
            case _:
                raise KeyError("/".join(path))

    def _put(self, path: list[str]) -> None:
        match path:
            case ["api", ("prompts" | "chats") as kind, key]:
                self.app.stores[kind].write(key, self._body())
                self._json({})
            case ["api", "chats", key, part]:
                self.app.stores["chats"].write_part(key, part, self._body())
                self._json({})
            case _:
                raise KeyError("/".join(path))

    def _delete(self, path: list[str]) -> None:
        match path:
            case ["api", ("prompts" | "chats") as kind, key]:
                self.app.stores[kind].delete(key)
                self._json({})
            case _:
                raise KeyError("/".join(path))

    def _answer(self, act: Callable[[list[str]], None]) -> None:
        if not self._is_from_this_page():
            self._json({"error": "this server answers only its own page"}, HTTPStatus.FORBIDDEN)
            return
        path = [unquote(part) for part in urlsplit(self.path).path.split("/") if part]
        try:
            act(path)
        except (KeyError, FileNotFoundError) as error:
            self._json({"error": f"not found: {error}"}, HTTPStatus.NOT_FOUND)
        except (ValueError, TypeError) as error:
            self._json({"error": str(error)}, HTTPStatus.BAD_REQUEST)
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True

    def _is_from_this_page(self) -> bool:
        """Another website open in the same browser must not reach the models or the chats."""
        port = self.server.server_address[1]
        hosts = {f"{HOST}:{port}", f"localhost:{port}"}
        origin = self.headers.get("Origin")
        return self.headers.get("Host") in hosts and (
            origin is None or origin in {f"http://{host}" for host in hosts}
        )

    def _body(self) -> dict:
        length = int(self.headers.get("Content-Length", 0))
        if length > LARGEST_BODY:
            self.close_connection = True
            raise ValueError("this is too large to save")
        body = json.loads(self.rfile.read(length) or b"{}")
        if not isinstance(body, dict):
            raise ValueError("a JSON object is expected")
        return body

    def _file(self, name: str) -> None:
        path = (PAGE / name).resolve()
        if not path.is_relative_to(PAGE) or not path.is_file():
            raise FileNotFoundError(name)
        self._send(path.read_bytes(), mimetypes.guess_type(name)[0] or "application/octet-stream")

    def _json(self, value: object, status: HTTPStatus = HTTPStatus.OK) -> None:
        self._send(json.dumps(value, ensure_ascii=False).encode(), "application/json", status)

    def _send(self, content: bytes, kind: str, status: HTTPStatus = HTTPStatus.OK) -> None:
        self.send_response(status)
        self.send_header("Content-Type", f"{kind}; charset=utf-8" if kind.startswith("text/") else kind)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(content)

    def _stream(self, events: Iterator[dict]) -> None:
        """One JSON object per line, as they come. A page that goes away stops the run.

        The first event is taken before the answer starts, so that a wrong request still gets an error. A run
        that was stopped while it waited has no events.
        """
        first = next(events, None)
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/x-ndjson")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        try:
            for event in () if first is None else chain((first,), events):
                self._line(event)
        finally:
            events.close()

    def _line(self, event: dict) -> None:
        self.wfile.write(json.dumps(event, ensure_ascii=False).encode() + b"\n")
        self.wfile.flush()

    def log_message(self, *_: object) -> None:
        """The terminal stays quiet: requests are the page's own business."""
