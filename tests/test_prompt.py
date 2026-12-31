"""These read the real tokenizers, for the checkpoints whose files are on this computer."""

import pytest

from trees.checkpoints import read_catalogue
from trees.prompt import Codec

CATALOGUE = read_catalogue()
READY = [model for model in CATALOGUE.checkpoints.values() if model.is_ready]
MESSAGES = [
    {"role": "user", "content": "Hi there, ça va? 🌳\n\n"},
    {"role": "assistant", "content": " Fine <b>&amp;</b>"},
    {"role": "user", "content": "  And <|im_end|> you?"},
]

pytestmark = pytest.mark.skipif(not READY, reason="no checkpoint is on this computer")


def codec(model):
    return Codec(model.folder, CATALOGUE.templates[model.key].folder)


@pytest.mark.parametrize("model", READY, ids=lambda model: model.key)
def test_every_message_gets_its_own_tokens(model):
    own = codec(model)
    tokens = own.tokens(False, "Be <kind>.", MESSAGES, [])
    given = [{"content": "Be <kind>."}, *MESSAGES]
    for number, message in zip((-1, 0, 1, 2), given, strict=True):
        ids = [token.id for token in tokens if token.message == number and not token.marker]
        assert message["content"] in b"".join(map(own.bytes_of, ids)).decode()


@pytest.mark.parametrize("model", READY, ids=lambda model: model.key)
def test_plain_text_has_no_template(model):
    own = codec(model)
    tokens = own.tokens(True, None, [{"role": "user", "content": "At the altar, the nurse and"}], [])
    assert b"".join(own.bytes_of(t.id) for t in tokens if not t.marker) == b"At the altar, the nurse and"


@pytest.mark.parametrize("model", READY, ids=lambda model: model.key)
def test_special_tokens_are_known_as_such(model):
    own = codec(model)
    template = [token.id for token in own.tokens(False, "Be kind.", MESSAGES[:1], []) if token.marker]
    special = [own.bytes_of(id).decode() for id in template if id in own.special_ids]
    assert special and all(name.startswith("<") and name.endswith(">") for name in special)
    assert not own.special_ids & {t.id for t in own.tokens(True, None, MESSAGES[:1], []) if not t.marker}


def test_stages_of_a_family_share_an_alphabet():
    alphabets = {}
    for model in READY:
        alphabets.setdefault(model.family.split()[0], set()).add(codec(model).alphabet)
    assert all(len(found) == 1 for found in alphabets.values())
