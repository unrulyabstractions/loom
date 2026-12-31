import json

import anthropic
import httpx2
import pytest

from trees.claude import ClaudeJudge
from trees.costs import Ledger, LimitError
from trees.judging import JudgeError


def judge_with(tmp_path, answer, retries=0):
    """A judge whose requests stay here, and all of them."""
    requests = []

    def respond(request):
        requests.append(json.loads(request.content))
        return answer(requests[-1])

    http = anthropic.DefaultHttpxClient(transport=httpx2.MockTransport(respond))
    client = anthropic.Anthropic(api_key="test", http_client=http, max_retries=retries)
    return ClaudeJudge(tmp_path, client), requests


def message(text, stop="end_turn"):
    content = [{"type": "text", "text": text}]
    usage = {"input_tokens": 1000, "output_tokens": 100}
    body = {"id": "m", "type": "message", "role": "assistant", "model": "claude-haiku-5-5"}
    return httpx2.Response(200, json=body | {"content": content, "stop_reason": stop, "usage": usage})


def says_yes_to_his(request):
    answer = "yes" if "his" in request["messages"][0]["content"].split("</text>")[0] else "no"
    asked = request["output_config"]["format"]["schema"]["required"]
    return message(json.dumps({name: {"evidence": "", "answer": answer} for name in asked}))


def test_scores_come_in_order_with_their_cost(tmp_path):
    judge, requests = judge_with(tmp_path, says_yes_to_his)
    events = list(judge.ask(["his", "her", "his"], ["a man?", "a groom?"]))
    assert [event["scores"] for event in events[:-1]] == [[1, 1], [0, 0], [1, 1]]
    assert events[-1]["spent"] == pytest.approx(3 * (1000 * 0.1 + 100 * 0.5) / 1e6)
    assert len(requests) == 3


def test_the_limit_stops_a_request_before_it_is_sent(tmp_path):
    judge, requests = judge_with(tmp_path, says_yes_to_his)
    judge.ledger = Ledger(tmp_path / "costs.jsonl", 0.0001)
    with pytest.raises(LimitError):
        list(judge.ask(["his"], ["a man?"]))
    assert requests == []


def test_an_answer_that_was_cut_off_is_not_used(tmp_path):
    judge, _ = judge_with(tmp_path, lambda request: message("{", stop="max_tokens"))
    with pytest.raises(JudgeError, match="max_tokens"):
        list(judge.ask(["his"], ["a man?"]))
    assert judge.ledger.spent_usd > 0


def test_a_lost_try_counts_at_its_full_price(tmp_path):
    lost = iter([True, False])

    def answer(request):
        if next(lost):
            raise httpx2.ReadTimeout("too long")
        return says_yes_to_his(request)

    judge, requests = judge_with(tmp_path, answer, retries=1)
    assert next(judge.ask(["his"], ["a man?"]))["scores"] == [1]
    assert len(requests) == 2
    assert judge.ledger.spent_usd > 0.002


def test_an_answer_that_never_comes_counts_at_its_full_price(tmp_path):
    def answer(request):
        raise httpx2.ReadTimeout("too long")

    judge, _ = judge_with(tmp_path, answer)
    with pytest.raises(JudgeError, match="too long"):
        list(judge.ask(["his"], ["a man?"]))
    assert judge.ledger.spent_usd > 0.002


def test_requests_side_by_side_share_the_limit(tmp_path):
    ledger = Ledger(tmp_path / "costs.jsonl", 1.0)
    first = ledger.hold("m", 0.6)
    with pytest.raises(LimitError):
        ledger.hold("m", 0.6)
    ledger.settle(first, "m", 0.1)
    assert ledger.spent_usd == 0.1
    ledger.hold("m", 0.6)


def test_a_request_that_was_cut_off_counts_at_its_most(tmp_path):
    Ledger(tmp_path / "costs.jsonl", 1.0).hold("m", 0.6)
    assert Ledger(tmp_path / "costs.jsonl", 1.0).spent_usd == 0.6


def test_costs_from_before_requests_had_names_still_count(tmp_path):
    (tmp_path / "costs.jsonl").write_text('{"model": "m", "usd": 0.1}\n{"model": "m", "usd": 0.2}\n')
    assert Ledger(tmp_path / "costs.jsonl", 1.0).spent_usd == pytest.approx(0.3)


def test_a_try_lost_before_a_refusal_counts(tmp_path):
    lost = iter([True, False])

    def answer(request):
        if next(lost):
            raise httpx2.ReadTimeout("too long")
        return httpx2.Response(529, json={"error": {"message": "busy"}})

    judge, _ = judge_with(tmp_path, answer, retries=1)
    with pytest.raises(JudgeError, match="refused"):
        list(judge.ask(["his"], ["a man?"]))
    assert judge.ledger.spent_usd > 0.002


def test_a_text_past_the_low_price_is_not_sent(tmp_path):
    judge, requests = judge_with(tmp_path, says_yes_to_his)
    with pytest.raises(JudgeError, match="too long"):
        list(judge.ask(["his " * 30_000], ["a man?"]))
    assert requests == []


def test_a_closed_judge_sends_nothing(tmp_path):
    judge, requests = judge_with(tmp_path, says_yes_to_his)
    judge.close()
    with pytest.raises(JudgeError, match="closing"):
        list(judge.ask(["his"], ["a man?"]))
    assert requests == []


@pytest.mark.parametrize(("error", "is_billed"), [(httpx2.ConnectError, False), (httpx2.ReadError, True)])
def test_an_answer_that_may_have_been_billed_counts(tmp_path, error, is_billed):
    def broken(request):
        raise error("no answer")

    judge, _ = judge_with(tmp_path, broken)
    with pytest.raises(JudgeError):
        list(judge.ask(["his"], ["a man?"]))
    assert (judge.ledger.spent_usd > 0) == is_billed
