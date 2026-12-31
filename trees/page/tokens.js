// Tokens on the page: coloured by what the model made of them, with a tip on hover while they are.

import { $, el } from "./dom.js";
import { candidateName, DARKEST, decimal, name, percent } from "./numbers.js";
import { state } from "./state.js";

const OTHERS = 4; // likely tokens that the tip names beside the one that came
const STRONGEST = 62; // percent of the full colour, so that the text on it stays easy to read

// The tokens of a message as elements that know their place. `from` is the index of the first one.
export function spans(tokens, key, from = 0) {
  return tokens.map((token, index) => span(token, key, from + index));
}

function span(token, key, index) {
  const node = el("span", { class: classOf(token), "data-key": key, "data-index": index });
  const value = state.colour === "entropy" ? token.entropy : token.surprisal;
  if (state.colour === "surprisal" || state.colour === "entropy") {
    if (value !== null && !token.marker) node.style.setProperty("--heat", `${Math.round((Math.min(1, value / DARKEST) * STRONGEST))}%`);
  }
  if (state.colour === "tokens" || token.marker) node.textContent = name(token);
  else node.textContent = token.text;
  if (/\n$/.test(token.text) && state.colour === "tokens") return [node, "\n"];
  return node;
}

function classOf(token) {
  return ["t", token.marker && "marker", token.given && "given"].filter(Boolean).join(" ");
}

export function tokenAt(node) {
  const { key, index } = node.dataset;
  return state.readings.get(key)?.tokens[Number(index)];
}

// What the model made of one token, written into the tip.
export function tipOf(token, isReply = false) {
  const known = token.surprisal !== null;
  const others = known ? (token.top ?? []).filter(([id]) => id !== token.id).slice(0, OTHERS) : [];
  const row = (label, value) => el("span", {}, el("small", {}, label), value);
  $("#tip").replaceChildren(el("b", {}, name(token) || "∅"), ...[
    known ? row("probability", percent(Math.exp(-token.surprisal))) : null,
    known ? row("rank", token.rank.toLocaleString("en")) : null,
    known ? row("surprise", `${decimal(token.surprisal, state.unit)} ${state.unit}`) : null,
    known ? row("entropy", `${decimal(token.entropy, state.unit)} ${state.unit}`) : null,
    row("id", token.id),
    token.marker || token.given ? row("written by", token.given ? "you" : isReply ? "the model" : "the template") : null,
    others.length ? el("div", { class: "others" }, others.map((other) => row(candidateName(other), percent(Math.exp(other[3]))))) : null,
  ].filter(Boolean));
}

// One tip for the whole page: for tokens while they are coloured, and for whatever carries a `data-tip`.
export function watchTips() {
  let pressed = null; // whatever was clicked stays quiet until the pointer leaves it
  document.addEventListener("mouseover", (event) => {
    const node = event.target.closest?.(".t, [data-tip]");
    if (node && node === pressed) return;
    pressed = null;
    if (node?.dataset.tip) {
      $("#tip").replaceChildren(node.dataset.tip);
      return showTip(node.getBoundingClientRect());
    }
    const token = node && state.colour !== "text" && tokenAt(node);
    if (!token) return showTip(null);
    tipOf(token, state.chat.messages[node.dataset.key]?.role === "assistant");
    showTip(node.getClientRects()[0] ?? node.getBoundingClientRect());
  });
  document.addEventListener("pointerdown", (event) => { pressed = event.target.closest?.(".t, [data-tip]") ?? null; showTip(null); });
  document.addEventListener("scroll", () => showTip(null), true);
}

export function showTip(box) {
  const tip = $("#tip");
  tip.hidden = !box;
  if (!box) return;
  const middle = box.width ? box.left + box.width / 2 : box.left;
  const left = Math.min(innerWidth - tip.offsetWidth - 8, Math.max(8, middle - tip.offsetWidth / 2));
  const isAbove = box.top > tip.offsetHeight + 12;
  tip.style.translate = `${left}px ${isAbove ? box.top - tip.offsetHeight - 8 : box.bottom + 8}px`;
}
