// What a model really reads: the system prompt, the prompt, and the special tokens that the template writes around
// them. A reading brings all of them with their numbers. Before that, the server spells them out without the model.

import { post } from "./api.js";
import { formOf } from "./chat.js";
import { el } from "./dom.js";
import { changed, defaultSystem, modelOf, signature, state } from "./state.js";
import { spans } from "./tokens.js";
import { leadKey, systemKey } from "./tree.js";

const ASK_AFTER_MS = 150; // someone may be typing
const [SYSTEM, PROMPT, LEAD] = [-1, 0, 1]; // whose each token is, in a conversation of one prompt
const known = new Map(); // a format and system prompt -> its tokens by whose they are
let wanted = null;
let last = { family: null, tokens: new Map() };

// The tokens around any first prompt, or the last ones known while the server has not answered yet.
function templateOf({ model: signed, plain, system }) {
  const model = modelOf(signed);
  const before = model?.family === last.family ? last.tokens : new Map();
  if (!model?.ready) return before;
  const body = { model: model.key, plain, system: plain ? null : system, messages: [{ role: "user", content: "x" }] };
  const key = JSON.stringify([model.family, body.plain, body.system]);
  if (!known.has(key)) {
    if (!wanted) setTimeout(ask, ASK_AFTER_MS);
    wanted = { key, body };
    return before;
  }
  last = { family: model.family, tokens: known.get(key) };
  return last.tokens;
}

async function ask() {
  const { key, body } = wanted;
  wanted = null;
  const { tokens } = await post("tokens", body).catch(() => ({ tokens: [] }));
  known.set(key, Map.groupBy(tokens.map((token) => ({ ...token, surprisal: null, entropy: null })), (token) => token.message));
  changed();
}

const nextForm = () => ({ model: signature(), plain: state.plain, system: state.system ?? defaultSystem() });

// How many tokens the next system prompt has.
export const systemCount = () => templateOf(nextForm()).get(SYSTEM)?.filter((token) => !token.marker).length ?? 0;

const isSpecial = (token) => token.marker && /^<.+>$/.test(token.text);

// What the template writes before a text: the end of the text before it, and the start of its own.
function split(tokens = []) {
  const first = tokens.findIndex((token) => !token.marker);
  const length = first < 0 ? tokens.length : first;
  const cut = Math.max(0, tokens.slice(0, length).findLastIndex(isSpecial));
  return { closing: tokens.slice(0, cut), opening: tokens.slice(cut, length), cut, own: tokens.slice(length), length };
}

const chips = (tokens = [], key = "", from = 0) => (state.special && tokens.length ? el("span", { class: "special" }, spans(tokens, key, from)) : null);

const words = (own, key, from, text) => (state.colour === "text" || !own.length ? text : spans(own, key, from));

// The system prompt of a tree as the model reads it, or that of the next one. `box` stands in for its text.
export function systemWords(root, box = null) {
  const form = root ? formOf(state.chat, root.key) : nextForm();
  const key = root && systemKey(root.key);
  const tokens = state.readings.get(key)?.tokens ?? templateOf(form).get(SYSTEM);
  const { opening, own, length } = split(tokens);
  const { closing } = split(state.readings.get(root?.key)?.tokens ?? templateOf(form).get(PROMPT));
  return [chips(tokens?.slice(0, length) ?? opening, key), box ?? el("span", { class: "own" }, words(own, key, length, form.system)), chips(closing, root?.key)].filter(Boolean);
}

export function promptWords(message) {
  const form = formOf(state.chat, message.key);
  const reading = state.readings.get(message.key);
  const first = message.parent ? [] : templateOf(form).get(PROMPT);
  const { closing, opening, cut, own, length } = split(reading?.tokens ?? first);
  const lead = state.readings.get(leadKey(message.key))?.tokens ?? templateOf(form).get(LEAD);
  const before = message.parent || form.plain ? chips([...closing, ...opening], message.key) : chips(opening, message.key, cut);
  return [before, el("span", { class: "own" }, reading ? words(own, message.key, length, message.content) : message.content), chips(lead, leadKey(message.key))].filter(Boolean);
}
