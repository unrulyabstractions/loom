import http.client
import json
import threading
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest

from trees.checkpoints import Catalogue, Checkpoint
from trees.prompt import Token
from trees.server import App, make_server
from trees.store import Store, chat_summary, prompt_summary

MODEL = Checkpoint("olmo/rl", "Olmo", "RL", "org/olmo", "0" * 40, (16, 4), 1)


class FakeRun:
    def __init__(self, work):
        self.work, self.is_stopped = work, False

    def events(self):
        yield {"type": "loading"}
        yield {"type": "done", "speed": 1.0}

    def stop(self):
        self.is_stopped = True


class FakeEngine:
    loaded = None

    def __init__(self):
        self.runs = []

    def codec(self, model):
        """Every message is one token, after one of the template."""
        pieces = [b"<start>"]

        def tokens(plain, system, messages, reply):
            own = [
                Token(pieces.append(m["content"].encode()) or len(pieces) - 1, n, False)
                for n, m in enumerate(messages)
            ]
            return [Token(0, 0, True), *own]

        more = {"default_system": "", "sampling": {}}
        return SimpleNamespace(tokens=tokens, bytes_of=pieces.__getitem__, **more)

    def submit(self, work):
        self.runs.append(FakeRun(work))
        return self.runs[-1]


class NoEmbedder:
    ledger = SimpleNamespace(spent_usd=0.0)

    def known(self, texts):
        return False

    def embed(self, texts):
        raise AssertionError("a text would have gone to OpenAI")


class FakeJudge:
    name, service = "Haiku", "Anthropic"
    usd_per_input_token, usd_per_output_token, tokens_per_question = 1e-7, 5e-7, 100

    def ask(self, texts, questions):
        yield {"type": "scores", "text": 0, "scores": [1]}


@pytest.fixture
def site(tmp_path, monkeypatch):
    monkeypatch.setattr(Checkpoint, "is_ready", True)
    engine = FakeEngine()
    catalogue = Catalogue({MODEL.key: MODEL}, {MODEL.key: MODEL}, MODEL, 4)
    stores = Store(tmp_path / "prompts", prompt_summary), Store(tmp_path / "chats", chat_summary)
    server = make_server(App(catalogue, engine, NoEmbedder(), {"claude": FakeJudge()}, *stores), 0)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]

    def ask(method, path, body=None, **headers):
        connection = http.client.HTTPConnection("127.0.0.1", port)
        connection.request(method, path, None if body is None else json.dumps(body), headers)
        response = connection.getresponse()
        return response.status, response.read()

    yield ask, engine
    server.shutdown()
    server.server_close()


RUN = {"model": MODEL.key, "bits": 4, "system": "Be kind", "messages": [{"role": "user", "content": "Hi"}]}


def test_a_run_comes_as_one_event_per_line(site):
    ask, engine = site
    status, answer = ask(
        "POST", "/api/run", RUN | {"reply": [1, 2], "start": " his", "settings": {"replies": 3}}
    )
    assert status == 200
    assert [json.loads(line)["type"] for line in answer.splitlines()] == ["loading", "done"]
    work = engine.runs[0].work
    assert (work.bits, work.system, work.reply, work.start) == (4, "Be kind", (1, 2), " his")
    assert work.settings.replies == 3


def test_a_run_that_was_stopped_while_it_waited_is_empty(site, monkeypatch):
    ask, _ = site
    monkeypatch.setattr(FakeRun, "events", lambda self: iter(()))
    assert ask("POST", "/api/run", RUN) == (200, b"")


def test_plain_text_has_no_system_prompt(site):
    ask, engine = site
    ask("POST", "/api/run", RUN | {"plain": True})
    assert engine.runs[0].work.system is None


def test_the_tokens_of_a_prompt_come_without_a_run(site):
    ask, engine = site
    status, answer = ask("POST", "/api/tokens", {"model": MODEL.key, "messages": RUN["messages"]})
    assert status == 200 and engine.runs == []
    assert [(t["text"], t["message"], t["marker"]) for t in json.loads(answer)["tokens"]] == [
        ("<start>", 0, True),
        ("Hi", 0, False),
    ]


def test_the_judges_are_listed_with_their_prices(site):
    ask, _ = site
    listed = json.loads(ask("GET", "/api/state")[1])["judges"]
    assert [(judge["key"], judge["service"], judge["output"]) for judge in listed] == [
        ("claude", "Anthropic", 5e-7),
        ("mac", None, 0),
    ]


def test_only_the_named_judge_gets_the_texts(site):
    ask, engine = site
    work = {"texts": ["a"], "questions": ["b?"]}
    assert json.loads(ask("POST", "/api/judge", work | {"by": "claude"})[1])["scores"] == [1]
    assert engine.runs == []
    ask("POST", "/api/judge", work | {"by": "mac"})
    assert engine.runs[0].work.questions == ("b?",)


def test_wrong_requests_get_a_reason(site):
    ask, _ = site
    status, answer = ask("POST", "/api/run", RUN | {"settings": {"temperature": 9}})
    assert status == 400 and "temperature" in json.loads(answer)["error"]
    assert ask("POST", "/api/run", RUN | {"model": "none"})[0] == 404
    assert ask("GET", "/api/chats/none")[0] == 404


def test_other_websites_are_refused(site):
    ask, _ = site
    assert ask("GET", "/api/chats", Origin="https://example.com")[0] == 403
    assert ask("GET", "/api/chats", Host="example.com")[0] == 403


@pytest.mark.parametrize(
    "path", ["/../server.py", "/%2e%2e/server.py", "/art/..%2f..%2fserver.py", "/api/chats/..%2fx"]
)
def test_files_outside_the_page_stay_closed(site, path):
    ask, _ = site
    assert ask("GET", path)[0] == 404


def test_the_page_and_its_parts_are_served(site):
    ask, _ = site
    for path in ("/", "/style.css", "/app.js", "/art/roboto-mono.woff2"):
        status, content = ask("GET", path)
        assert status == 200 and content


def test_several_tabs_can_open_at_once(site):
    ask, _ = site
    with ThreadPoolExecutor(80) as pool:
        answers = list(pool.map(lambda _: ask("GET", "/app.js")[0], range(80)))
    assert answers == [200] * 80


def test_texts_do_not_leave_unless_asked_to(site):
    ask, _ = site
    status, answer = ask(
        "POST", "/api/diversity", {"groups": [["a b", "a c"]], "pattern": "", "embed": False}
    )
    found = json.loads(answer)
    assert status == 200 and not found["embedded"]
    assert found["groups"][0]["similarity"] is None and found["groups"][0]["repeated_1"] == pytest.approx(
        0.25
    )
