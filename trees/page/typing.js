// Typing on the board. The words go where the tree is chosen: into a new prompt, after the words of a reply, or
// under a finished one as the next message.

import { addMessage, formOf, spotOf, staysIn } from "./chat.js";
import { el, PRIVATE } from "./dom.js";
import { changed, isBusy, isEmpty, set, state } from "./state.js";
import { atPrompt, textOf } from "./tree.js";
import { blankPlace, bringIn, choose, growHere, openBlank, walk } from "./board.js";
import { grow, growAll } from "./write.js";

const HINTS = { prompt: "Type anything", start: "Start the reply", words: "", next: "Say something back" };
export const typing = el("span", { class: "typing", contenteditable: "plaintext-only", role: "textbox", "aria-multiline": "true", "aria-label": "Write here", ...PRIVATE });
let form = "prompt";
let example = null; // what an example brings along: { starts, questions }

const isFinished = (point) => Boolean(point.kind === "text" && point.tokens.at(-1)?.marker);

// Where new replies start at a point, or null where the reply has ended.
export const placeOf = (point) => (!point || isFinished(point) ? null : point.spot);

export function seat(host, point) {
  form = !point ? "prompt" : point.kind === "prompt" ? "start" : isFinished(point) ? "next" : "words";
  typing.dataset.hint = HINTS[form];
  typing.className = `typing as-${form}`;
  typing.classList.toggle("long", typing.textContent.length > 90);
  if (host && typing.parentNode !== (form === "words" ? host.firstChild : host)) (form === "words" ? host.firstChild : host).append(typing);
  typing.hidden = isBusy() || !host;
}

export function write(text, brought = null) {
  openBlank();
  typing.textContent = text;
  example = brought;
  changed();
  requestAnimationFrame(() => {
    typing.focus({ preventScroll: true });
    getSelection().selectAllChildren(typing);
    getSelection().collapseToEnd();
  });
}

const clear = () => (typing.textContent = "");

// A word that goes on from other words needs a space before it, unless there is one.
function spaced(before, text) {
  return /\S$/.test(before) && /^[\p{L}\p{N}"“'‘(]/u.test(text) ? ` ${text}` : text;
}

export async function send() {
  if (isBusy()) return;
  const text = typing.textContent;
  const { chat, spot } = state;
  if (form === "next") {
    if (!text.trim()) return;
    clear();
    return grow(spot, { next: text });
  }
  if (form === "prompt") {
    if (!text.trim()) return;
    const message = addMessage({ parent: null, role: "user", content: text, at: blankPlace() });
    const { starts = [], questions } = example ?? {};
    if (questions && !chat.questions.length) Object.assign(chat, questions);
    clear();
    example = null;
    set({ spot: atPrompt(message.key) });
    return starts.length ? growAll(message.key, starts) : grow(spotOf(chat, message.key));
  }
  if (!text) return growHere();
  const before = form === "words" ? textOf(state.readings.get(spot.reply).tokens.slice(0, spot.depth)) : (staysIn(chat, spot) ? formOf(chat, spot.prompt).plain : state.plain) ? chat.messages[spot.prompt].content : "";
  clear();
  return grow(spot, { start: spaced(before, text) });
}

export function watchTyping() {
  typing.addEventListener("input", () => {
    if (typing.textContent === "\n") clear(); // what is left when all was deleted
    if (!typing.textContent) example = null;
    changed();
    requestAnimationFrame(() => requestAnimationFrame(() => !isEmpty() && bringIn()));
  });
  typing.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) event.preventDefault(), send();
    else if (event.key.startsWith("Arrow") && !typing.textContent) event.preventDefault(), walk(event.key);
  });
  // Letters go to the board from wherever the page has no other use for them.
  document.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || document.querySelector("dialog[open]")) return;
    if (event.target.closest?.("input, textarea, button, select, [contenteditable]")) return;
    if (event.key.length === 1) openBlank(), typing.focus({ preventScroll: true });
    if (event.key === "Enter") event.preventDefault(), send();
    else if (event.key.startsWith("Arrow")) event.preventDefault(), walk(event.key);
  });
}

// Escape empties the line first, then lets go of the place.
export function letGo() {
  if (typing.textContent) return clear(), changed(), true;
  if (state.spot) return choose(null), true;
  return false;
}
