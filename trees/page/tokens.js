// Tokens on the page: coloured by what the model made of them, with a tip on hover.

import { $, el } from "./dom.js";
import { DARKEST, decimal, name, percent } from "./numbers.js";
import { state } from "./state.js";

const STRONGEST = 62; // percent of the full colour, so that the text on it stays easy to read

// The tokens of a message as elements that know their place. `from` is the index of the first one.
export function spans(tokens, key, from = 0) {
  return tokens.map((token, index) => span(token, key, from + index));
}

function span(token, key, index) {
  const node = el("span", { class: classOf(token, key, index), "data-key": key, "data-index": index });
  const value = state.colour === "entropy" ? token.entropy : token.surprisal;
  if (state.colour === "surprisal" || state.colour === "entropy") {
    if (value !== null && !token.marker) node.style.setProperty("--heat", `${Math.round((Math.min(1, value / DARKEST) * STRONGEST))}%`);
  }
  if (state.colour === "tokens" || token.marker) node.textContent = name(token);
  else node.textContent = token.text;
  if (/\n$/.test(token.text) && state.colour === "tokens") return [node, "\n"];
  return node;
}

function classOf(token, key, index) {
  const isChosen = state.token?.message === key && state.token.index === index;
  return ["t", token.marker && "marker", token.given && "given", isChosen && "chosen"].filter(Boolean).join(" ");
}

export function tokenAt(node) {
  const { key, index } = node.dataset;
  return state.readings.get(key)?.tokens[Number(index)];
}

// One tip for every token on the page.
export function watchTokens() {
  const tip = $("#tip");
  document.addEventListener("mouseover", (event) => {
    const node = event.target.closest?.(".t");
    const token = node && tokenAt(node);
    if (!token) return void (tip.hidden = true);
    const known = token.surprisal !== null;
    tip.replaceChildren(
      el("b", {}, name(token) || "∅"),
      el("span", {}, `token ${token.id}${token.marker ? ", from the template" : token.given ? ", given" : ""}`),
      known ? el("span", {}, `probability ${percent(Math.exp(-token.surprisal))}, rank ${token.rank.toLocaleString("en")}`) : el("span", {}, "the first token has no numbers"),
      known ? el("span", {}, `surprisal ${decimal(token.surprisal, state.unit)}, entropy ${decimal(token.entropy, state.unit)} ${state.unit}`) : null,
    );
    showTip(node.getClientRects()[0] ?? node.getBoundingClientRect());
  });
  document.addEventListener("scroll", () => (tip.hidden = true), true);
}

export function showTip(box) {
  const tip = $("#tip");
  tip.hidden = false;
  const left = Math.min(innerWidth - tip.offsetWidth - 8, Math.max(8, box.left));
  const isAbove = box.top > tip.offsetHeight + 12;
  tip.style.translate = `${left}px ${isAbove ? box.top - tip.offsetHeight - 6 : box.bottom + 6}px`;
}
