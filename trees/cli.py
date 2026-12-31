"""Open the page and answer it until Ctrl-C."""

import argparse
import threading
import webbrowser
from pathlib import Path

from .checkpoints import read_catalogue
from .claude import ClaudeJudge
from .embeddings import Embedder
from .engine import Engine
from .openrouter import read_judges
from .server import HOST, App, make_server
from .store import Store, chat_summary, prompt_summary

SAVED = Path(__file__).parents[1] / "saved"


def main() -> None:
    parser = argparse.ArgumentParser(prog="trees", description=__doc__)
    parser.add_argument("--port", type=int, default=8020)
    parser.add_argument("--saved", type=Path, default=SAVED, help="where chats and prompts are kept")
    parser.add_argument("--no-browser", action="store_true", help="only print the address")
    args = parser.parse_args()
    catalogue = read_catalogue()
    app = App(
        catalogue,
        Engine(catalogue),
        Embedder(args.saved / "embeddings"),
        read_judges(args.saved / "openrouter") | {"claude": ClaudeJudge(args.saved / "claude")},
        prompts=Store(args.saved / "prompts", prompt_summary),
        chats=Store(args.saved / "chats", chat_summary),
    )
    server = make_server(app, args.port)
    threading.Thread(target=app.state, daemon=True).start()  # reads the tokenizers before the page asks
    address = f"http://{HOST}:{server.server_address[1]}/"
    print(f"{address}  (Ctrl-C to stop)", flush=True)
    if not args.no_browser:
        webbrowser.open(address)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print()
    finally:
        for judge in app.judges.values():
            judge.close()
        app.downloads.stop_all()
        server.server_close()
