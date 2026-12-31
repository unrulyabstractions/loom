import json

import pytest

from trees.store import Store, chat_summary, prompt_summary

CHAT = {
    "updated": 2,
    "title": "Nurse",
    "plain": False,
    "messages": {"a": {"key": "a", "parent": None, "role": "user", "content": "Hi", "settings": {}}},
}


def test_a_chat_is_listed_with_its_texts(tmp_path):
    chats = Store(tmp_path, chat_summary)
    chats.write("one", CHAT)
    [listed] = chats.list()
    assert listed["id"] == "one" and listed["texts"][0]["content"] == "Hi"
    assert "settings" not in listed["texts"][0]


def test_readings_are_joined_and_leave_with_their_chat(tmp_path):
    chats = Store(tmp_path, chat_summary)
    chats.write("one", CHAT)
    chats.write_part("one", "a", {"tokens": [1]})
    chats.write_part("one", "b", {"tokens": [2]})
    assert json.loads(chats.read_parts("one")) == {"a": {"tokens": [1]}, "b": {"tokens": [2]}}
    assert len(chats.list()) == 1
    chats.delete("one")
    assert chats.list() == [] and list(tmp_path.iterdir()) == []


def test_newest_first_and_broken_files_are_left_out(tmp_path, capsys):
    prompts = Store(tmp_path, prompt_summary)
    for key, updated in (("old", 1), ("new", 3)):
        prompts.write(key, {"updated": updated, "name": key, "kind": "system", "text": "t"})
    (tmp_path / "broken.json").write_text("{")
    assert [prompt["id"] for prompt in prompts.list()] == ["new", "old"]
    assert "broken" in capsys.readouterr().out


@pytest.mark.parametrize("key", ["../x", "", "A", "a/b", ".x"])
def test_a_key_cannot_leave_the_folder(tmp_path, key):
    store = Store(tmp_path, prompt_summary)
    with pytest.raises(KeyError):
        store.read(key)
    with pytest.raises(KeyError):
        store.write_part("fine", key, {})
