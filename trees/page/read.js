// The replies that pass through a place, to read them whole, and the numbers of their tokens.

import { axisColour, questionsOf, scoresOf } from "./axes.js";
import { dominant } from "./behavior.js";
import { bringIn, choose } from "./board.js";
import { formOf, removeMessage, spotOf } from "./chat.js";
import { el, icon, shape } from "./dom.js";
import { counted, csv, DARKEST, decimal, name, perplexity, totals, UNITS } from "./numbers.js";
import { act, note, pills, toggle } from "./panel.js";
import { alphabetOf, changed, isBusy, keep, modelName, pickId, set, signature, state } from "./state.js";
import { toast } from "./toast.js";
import { showTip, spans, tipOf } from "./tokens.js";
import { promptWords, systemWords } from "./template.js";
import { look, placeIn, textOf } from "./tree.js";
import { grow, measure } from "./write.js";

const COLOURS = { text: "Text", tokens: "Tokens", surprisal: "Surprise", entropy: "Entropy" };
const MOST = 60;
const CHART = { width: 380, height: 54 };

export function drawRead() {
  const place = placeIn(state.chat, state.spot);
  const colours = pills(COLOURS, state.colour, (colour) => set({ colour }), "Colour");
  if (!place) return { body: [colours, note("Type on the board, and read here.")] };
  const { before, through } = look(state.chat, state.readings, place, alphabetOf, keep);
  const isAlone = through.length === 1;
  return {
    body: [
      el("div", { class: "row" }, colours, toggle("Special tokens", state.special, (special) => set({ special }), "Everything that the model reads and writes, with what the chat template adds")),
      isHeat() ? scale() : null,
      place.depth && !isAlone ? el("p", { class: "prefix", "data-id": "prefix" }, textOf(before)) : asked(state.chat.messages[place.prompt]),
      through.slice(0, MOST).map((reply) => card(reply, place.depth, isAlone)),
      through.length > MOST ? note(`${through.length - MOST} more on the board`) : null,
    ],
    foot: numbers(place, through),
  };
}

const isHeat = () => state.colour === "surprisal" || state.colour === "entropy";

const scale = () => el("div", { class: `scale ${state.colour}` }, "0", el("i"), `${decimal(DARKEST, state.unit)}+ ${state.unit}`);

const shown = (tokens, key, from = 0) => spans(tokens, key, from).flat().filter((node) => state.special || !node.classList?.contains("marker"));

// The prompt with its system prompt, as the model reads them.
function asked(message) {
  const isFirst = !message.parent && !formOf(state.chat, message.key).plain;
  return [
    isFirst ? el("article", { class: "asked system", "data-id": "system" }, el("div", { class: `words ${state.colour}` }, systemWords(message))) : null,
    el("article", { class: "asked", "data-id": message.key }, el("div", { class: `words ${state.colour}` }, promptWords(message))),
  ];
}

function card(reply, depth, isAlone) {
  const reading = state.readings.get(reply.key);
  const scores = scoresOf(reply);
  const axis = scores ? dominant(scores) : -1;
  const from = isAlone ? 0 : depth;
  const words = isAlone && depth && depth < reading.tokens.length ? [el("span", { class: "before" }, shown(reading.tokens.slice(0, depth), reply.key)), shown(reading.tokens.slice(depth), reply.key, depth)] : shown(reading.tokens.slice(from), reply.key, from);
  const isPicked = state.picked.has(pickId(reply.key));
  const isWriting = state.run?.keys.has(reply.key);
  return el("article", { class: `reply${isWriting ? " writing" : ""}${isPicked ? " picked" : ""}`, "data-id": reply.key, style: axis >= 0 ? `--mark:${axisColour(axis)}` : null, onclick: (event) => goTo(event, reply) },
    el("header", {}, el("small", {}, modelName(reply.model)),
      scores ? el("div", { class: "dots" }, scores.map((score, index) => el("i", { class: score >= 0.5 ? "yes" : "", style: `--mark:${axisColour(index)}`, "data-tip": `${questionsOf()[index]} ${score.toFixed(2)}` }))) : null,
      isWriting ? null : el("div", { class: "acts" },
        reply.reason === "stop" || isBusy() ? null : act("more", "Go on", () => grow(spotOf(state.chat, reply.key), { replies: 1 })),
        act("copy", "Copy", () => navigator.clipboard.writeText(reply.content).then(() => toast("Copied"), () => toast("The browser did not allow it"))),
        act("trash", "Delete", () => isBusy() || toast("Deleted", removeMessage(reply.key))),
        act("check", isPicked ? "Picked" : "Pick", () => { if (!state.picked.delete(pickId(reply.key))) state.picked.add(pickId(reply.key)); changed(); }, { "aria-pressed": isPicked }))),
    el("div", { class: `words ${state.colour}${isAlone ? " whole" : ""}` }, words.flat().length ? words : el("i", {}, "The model said nothing.")),
    isAlone && reply.reason === "length" ? note("Cut at the length limit") : null);
}

function goTo(event, reply) {
  const token = event.target.closest(".t");
  if (getSelection().toString()) return; // someone selects text to copy
  choose(token && state.colour !== "text" ? { prompt: reply.parent, reply: reply.key, depth: Number(token.dataset.index) + 1 } : spotOf(state.chat, reply.key));
  requestAnimationFrame(() => requestAnimationFrame(() => bringIn()));
}

// ---- Numbers ----

function numbers(place, through) {
  const prompt = state.readings.get(place.prompt);
  const all = through.map((reply) => state.readings.get(reply.key));
  const rows = [
    ["Prompt", prompt && totals(prompt)],
    [through.length === 1 ? "Reply" : `${through.length} replies`, all.length ? totals({ tokens: all.flatMap(counted) }) : null],
  ].filter(([, sum]) => sum);
  const key = place.reply ?? (through.length === 1 ? through[0].key : place.prompt);
  const reading = state.readings.get(key);
  const isForeign = prompt && prompt.measured !== signature() && alphabetOf(prompt.measured) === alphabetOf(state.model) && !isBusy();
  return [
    reading?.tokens.length > 1 ? el("div", { class: "strips" }, strip(reading, key, "surprisal", place), strip(reading, key, "entropy", place)) : null,
    rows.length ? el("div", { class: "stats" }, el("span"), ["tokens", "cross-entropy", "perplexity", "entropy"].map((label) => el("small", {}, label)),
      rows.map(([label, sum]) => [el("small", {}, label), el("b", {}, sum.count.toLocaleString("en")), el("b", {}, decimal(sum.crossEntropy, state.unit)), el("b", {}, perplexity(sum.perplexity)), el("b", {}, decimal(sum.entropy, state.unit))])) : null,
    el("div", { class: "row" }, pills(Object.fromEntries(Object.keys(UNITS).map((unit) => [unit, unit])), state.unit, (unit) => set({ unit }), "Unit"),
      prompt ? el("small", { "data-tip": "The model behind the numbers of the prompt" }, modelName(prompt.measured)) : null,
      isForeign ? act("again", `Read the prompt with ${modelName(signature())}`, () => measure(place.prompt)) : null,
      act("download", "Tokens as CSV", () => saveTokens(place, through))),
  ];
}

// One thin bar per token.
function strip(reading, key, kind, place) {
  const values = reading.tokens.map((token) => (token.marker ? null : token[kind]));
  const top = Math.max(1, ...values.filter((value) => value !== null));
  const step = CHART.width / values.length;
  const chosen = place.reply === key && place.depth < values.length ? place.depth - 1 : -1;
  const bars = (isWanted) => values.map((value, index) => (value === null || !isWanted(index) ? "" : `M${(index * step).toFixed(2)} ${CHART.height}v${-Math.max(0.8, (value / top) * CHART.height).toFixed(2)}h${Math.max(0.5, step - (step > 3 ? 1.2 : 0)).toFixed(2)}V${CHART.height}z`)).join("");
  const at = (event) => { const box = event.currentTarget.getBoundingClientRect(); return Math.min(values.length - 1, Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * values.length))); };
  return el("figure", { class: `strip ${kind}`, "data-id": kind }, el("figcaption", {}, kind === "entropy" ? "Entropy" : "Surprise", el("small", {}, `${decimal(top, state.unit)} ${state.unit}`)),
    shape("svg", {
      viewBox: `0 0 ${CHART.width} ${CHART.height}`, preserveAspectRatio: "none",
      onmousemove: (event) => { tipOf(reading.tokens[at(event)]); showTip({ left: event.clientX, top: event.currentTarget.getBoundingClientRect().top, bottom: event.currentTarget.getBoundingClientRect().bottom }); },
      onmouseleave: () => showTip(null),
      onclick: (event) => { const message = state.chat.messages[key]; if (message.role === "assistant") choose({ prompt: message.parent, reply: key, depth: at(event) + 1 }); },
    }, shape("path", { d: bars((index) => index !== chosen) }), shape("path", { class: "now", d: bars((index) => index === chosen) })));
}

function saveTokens(place, through) {
  const parts = [["prompt", place.prompt], ...through.map((reply, index) => [`reply ${index + 1}`, reply.key])].map(([label, key]) => ({ label, reading: state.readings.get(key) })).filter((part) => part.reading);
  const link = el("a", { href: URL.createObjectURL(new Blob([csv(parts)], { type: "text/csv" })), download: "tokens.csv" });
  link.click();
  URL.revokeObjectURL(link.href);
}
