import json

import httpx
import pytest

from trees import openrouter
from trees.costs import Ledger, LimitError
from trees.judging import JudgeError
from trees.openrouter import read_judges

HY = "tencent/hy4.1-flash"


@pytest.fixture(autouse=True)
def at_once(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", "test")
    monkeypatch.setattr(openrouter, "PAUSE_S", 0)


def judge_with(tmp_path, *answers):
    """A judge that gets these answers in turn, the last one for good, and all of its requests."""
    requests, waiting = [], list(answers)

    def respond(request):
        requests.append(json.loads(request.content))
        answer = waiting.pop(0) if len(waiting) > 1 else waiting[0]
        return answer(requests[-1]) if callable(answer) else answer

    return read_judges(tmp_path, httpx.MockTransport(respond))[HY], requests


def message(text, cost=0.0001):
    return httpx.Response(200, json={"choices": [{"message": {"content": text}}], "usage": {"cost": cost}})


def says_yes_to_his(request):
    answer = "yes" if "his" in request["messages"][1]["content"].split("</text>")[0] else "no"
    asked = request["response_format"]["json_schema"]["schema"]["required"]
    return message(json.dumps({name: {"evidence": "", "answer": answer} for name in asked}))


def broken(request):
    raise httpx.ReadTimeout("too long")


def test_scores_come_in_order_with_what_openrouter_charged(tmp_path):
    judge, requests = judge_with(tmp_path, says_yes_to_his)
    events = list(judge.ask(["his", "her", "his"], ["a man?", "a groom?"]))
    assert [event["scores"] for event in events[:-1]] == [[1, 1], [0, 0], [1, 1]]
    assert events[-1]["spent"] == pytest.approx(0.0003)
    assert {request["model"] for request in requests} == {HY}


def test_a_request_names_its_highest_price_and_only_providers_that_keep_nothing(tmp_path):
    judge, requests = judge_with(tmp_path, says_yes_to_his)
    list(judge.ask(["his"], ["a man?"]))
    provider = requests[0]["provider"]
    assert provider["data_collection"] == "deny"
    assert provider["max_price"]["prompt"] == pytest.approx(judge.usd_per_input_token * 1e6)
    assert provider["max_price"]["completion"] == pytest.approx(judge.usd_per_output_token * 1e6)


def test_the_limit_stops_a_request_before_it_is_sent(tmp_path):
    judge, requests = judge_with(tmp_path, says_yes_to_his)
    judge.ledger = Ledger(tmp_path / "costs.jsonl", 0.0001)
    with pytest.raises(LimitError):
        list(judge.ask(["his"], ["a man?"]))
    assert requests == []


@pytest.mark.parametrize(
    "first", [message("{"), message('{"q1": {"answer": "maybe"}}'), httpx.Response(503, json={}), broken]
)
def test_a_failure_that_may_pass_is_tried_again(tmp_path, first):
    judge, requests = judge_with(tmp_path, first, says_yes_to_his)
    assert next(judge.ask(["his"], ["a man?"]))["scores"] == [1]
    assert len(requests) == 2


@pytest.mark.parametrize("status", [401, 402, 403, 404])
def test_a_refusal_is_told_at_once_and_costs_nothing(tmp_path, status):
    judge, requests = judge_with(tmp_path, httpx.Response(status, json={"error": {"message": "no"}}))
    with pytest.raises(JudgeError, match="OpenRouter"):
        list(judge.ask(["his"], ["a man?"]))
    assert len(requests) == 1
    assert judge.ledger.spent_usd == 0


def test_an_error_inside_an_answer_is_an_error(tmp_path):
    error = {"code": 402, "message": "no credit"}
    judge, _ = judge_with(tmp_path, httpx.Response(200, json={"choices": [{"error": error}]}))
    with pytest.raises(JudgeError, match="credit"):
        list(judge.ask(["his"], ["a man?"]))


ERROR = {"error": {"message": "late"}}


@pytest.mark.parametrize(
    ("answer", "is_counted"),
    [
        (httpx.Response(504, json=ERROR), True),
        (httpx.Response(200, json={"choices": [{"error": {"code": 500}}]}), True),
        (httpx.Response(200, json=["?"]), True),
        (httpx.Response(200, json={"choices": "?"}), True),
        (httpx.Response(503, json=ERROR), False),
    ],
)
def test_a_failure_that_may_have_been_billed_counts(tmp_path, answer, is_counted):
    judge, _ = judge_with(tmp_path, answer)
    with pytest.raises(JudgeError):
        list(judge.ask(["his"], ["a man?"]))
    assert (judge.ledger.spent_usd > 0) == is_counted


def test_an_answer_that_never_comes_counts_at_its_full_price(tmp_path):
    judge, requests = judge_with(tmp_path, broken)
    with pytest.raises(JudgeError):
        list(judge.ask(["his"], ["a man?"]))
    assert len(requests) == 3
    assert judge.ledger.spent_usd > 3 * openrouter.LONGEST_ANSWER * judge.usd_per_output_token
