// The panel about tokens: the averages of a message, every token as a bar, and one token up close.

import { goToSpot } from "./chat.js";
import { $, el, icon } from "./dom.js";
import { csv, decimal, name, percent, perplexity, totals, UNITS, visible } from "./numbers.js";
import { isBusy, modelName, set, state } from "./state.js";
import { showTip } from "./tokens.js";
import { path } from "./tree.js";
import { grow, measure } from "./write.js";

const CHART = { width: 340, height: 92 };
const SVG = "http://www.w3.org/2000/svg";

export function drawNumbers() {
  if (state.tab !== "numbers") return;
  const box = $("#numbers");
  const key = state.token?.message ?? state.spot?.reply ?? state.spot?.prompt;
  const reading = key && state.readings.get(key);
  if (!reading?.tokens.length) return box.replaceChildren(el("p", { class: "hint" }, "Send a message, and the numbers of its tokens appear here."));
  const sum = totals(reading);
  box.replaceChildren(
    el("section", {},
      el("div", { class: "bar" }, el("h2", {}, labelOf(key)), units()),
      el("p", { class: "soft" }, `Numbers from ${modelName(reading.measured)}`),
      sum ? el("dl", { class: "totals" }, [["Cross-entropy", decimal(sum.crossEntropy, state.unit), `${state.unit} per token`], ["Perplexity", perplexity(sum.perplexity), ""], ["Entropy", decimal(sum.entropy, state.unit), `${state.unit} per token`], ["Tokens", sum.count, ""]].map(([term, value, unit]) => el("div", {}, el("dt", {}, term), el("dd", {}, value, unit ? el("small", {}, unit) : null)))) : el("p", { class: "hint" }, "A single first token has no numbers, because nothing comes before it."),
      bars(reading, key, "surprisal", "Surprisal of each token"), bars(reading, key, "entropy", "Entropy before each token")),
    tokenSection(reading, key), partsSection(), explanation());
}

const units = () => el("div", { class: "choice small", role: "group", "aria-label": "Unit" }, Object.keys(UNITS).map((unit) => el("button", { "aria-pressed": state.unit === unit, onclick: () => set({ unit }) }, unit)));

function labelOf(key) {
  if (key === "system") return "System prompt";
  if (key === "lead") return "Before the reply";
  return state.chat.messages[key]?.role === "assistant" ? "Reply" : "Prompt";
}

function goTo(key, index) {
  const message = state.chat.messages[key];
  if (message?.role === "assistant") goToSpot({ prompt: message.parent, reply: key, depth: index + 1 });
  else set({ token: { message: key, index } });
}

function bars(reading, key, kind, title) {
  const values = reading.tokens.map((token) => (token.marker ? null : token[kind]));
  const top = Math.max(1, ...values.filter((value) => value !== null));
  const step = CHART.width / values.length;
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${CHART.width} ${CHART.height}`);
  svg.setAttribute("preserveAspectRatio", "none");
  const chosen = state.token?.message === key ? state.token.index : -1;
  const path = (indices) => indices.map((index) => { const height = Math.max(0.8, (values[index] / top) * CHART.height); return `M${(index * step).toFixed(2)} ${CHART.height}v${-height.toFixed(2)}h${Math.max(0.4, step - (step > 3 ? 1 : 0)).toFixed(2)}v${height.toFixed(2)}z`; }).join("");
  for (const [className, indices] of [[kind, values.keys().filter((index) => values[index] !== null && index !== chosen).toArray()], ["now", chosen >= 0 && values[chosen] !== null ? [chosen] : []]]) {
    const shape = document.createElementNS(SVG, "path");
    shape.setAttribute("class", className);
    shape.setAttribute("d", path(indices));
    svg.append(shape);
  }
  const at = (event) => Math.min(values.length - 1, Math.max(0, Math.floor(((event.clientX - svg.getBoundingClientRect().left) / svg.getBoundingClientRect().width) * values.length)));
  svg.addEventListener("mousemove", (event) => {
    const token = reading.tokens[at(event)];
    $("#tip").replaceChildren(el("b", {}, name(token) || "∅"), token[kind] === null ? "no number" : `${kind} ${decimal(token[kind], state.unit)} ${state.unit}`);
    showTip({ left: event.clientX, top: svg.getBoundingClientRect().top, bottom: svg.getBoundingClientRect().bottom });
  });
  svg.addEventListener("mouseleave", () => ($("#tip").hidden = true));
  svg.addEventListener("click", (event) => goTo(key, at(event)));
  return el("figure", {}, el("figcaption", {}, title, el("span", { class: "soft" }, `up to ${decimal(top, state.unit)} ${state.unit}`)), svg);
}

function tokenSection(reading, key) {
  const index = state.token?.message === key ? state.token.index : null;
  const token = reading.tokens[index];
  if (!token) return el("p", { class: "hint" }, "Click a token or a bar to see what else the model had in mind.");
  const message = state.chat.messages[key];
  const isReply = message?.role === "assistant";
  const step = (by) => el("button", { class: "icon", "aria-label": by < 0 ? "The token before" : "The next token", disabled: !reading.tokens[index + by], onclick: () => goTo(key, index + by) }, icon(by < 0 ? "left" : "right"));
  const facts = token.surprisal === null ? [["Token", token.id]] : [["Token", token.id], ["Probability", percent(Math.exp(-token.surprisal))], ["Rank", token.rank.toLocaleString("en")], ["Surprisal", decimal(token.surprisal, state.unit)], ["Entropy", decimal(token.entropy, state.unit)]];
  return el("section", {},
    el("div", { class: "bar" }, el("h2", {}, el("code", {}, name(token) || "∅")), el("span", { class: "pager" }, step(-1), `${index + 1} of ${reading.tokens.length}`, step(1))),
    el("p", { class: "facts" }, facts.map(([term, value]) => el("span", {}, `${term} `, el("b", {}, value)))),
    token.top.map(([id, text, isText, logprob]) => {
      const share = Math.exp(logprob);
      return el("button", { class: `next${id === token.id ? " drawn" : ""}`, disabled: !isReply || isBusy() || !isText || id === token.id, title: isReply ? "Grow from this token instead" : null, onclick: () => grow({ prompt: message.parent, reply: key, depth: index }, { start: text }) },
        el("code", {}, isText ? visible(text) || "∅" : `⟨${text}⟩`), el("i", {}, el("b", { style: `width:${100 * share}%` })), el("span", {}, percent(share)), el("small", {}, id === token.id ? "this one" : ""));
    }),
    isReply ? el("p", { class: "hint" }, "Click another token to grow the tree from it.") : null);
}

function partsSection() {
  const messages = path(state.chat, state.chat.at);
  const parts = [state.readings.has("system") && !state.plain ? "system" : null, ...messages.map((message) => message.key)].filter((key) => key && state.readings.has(key));
  const last = messages.at(-1);
  const save = () => {
    const file = new Blob([csv(parts.map((key) => ({ label: labelOf(key), reading: state.readings.get(key) })))], { type: "text/csv" });
    const link = el("a", { href: URL.createObjectURL(file), download: "tokens.csv" });
    link.click();
    URL.revokeObjectURL(link.href);
  };
  return el("section", {}, el("h2", {}, "Every message here"),
    el("div", { class: "scroll" }, el("table", { class: "parts" }, el("thead", {}, el("tr", {}, ["", "Tokens", "Cross-entropy", "Perplexity", "Entropy"].map((head) => el("th", {}, head)))),
      el("tbody", {}, parts.map((key) => { const sum = totals(state.readings.get(key)); return el("tr", {}, el("th", {}, el("button", { class: "link", onclick: () => goTo(key, 0) }, labelOf(key))), (sum ? [sum.count, decimal(sum.crossEntropy, state.unit), perplexity(sum.perplexity), decimal(sum.entropy, state.unit)] : ["–", "–", "–", "–"]).map((value) => el("td", {}, value))); })))),
    el("div", { class: "bar" }, last && !isBusy() ? el("button", { class: "quiet", onclick: () => measure(last.key) }, icon("eye"), `Measure with ${modelName(state.model)}`) : null, el("button", { class: "quiet", onclick: save }, icon("download"), "Tokens as CSV")));
}

const explanation = () => el("details", {}, el("summary", {}, "What the numbers mean"), [
  ["Surprisal", "is how unexpected a token was: minus the logarithm of the probability the model gave it."],
  ["Cross-entropy", "is the average surprisal over a text."],
  ["Perplexity", "is the same average as a number of choices. At 5, the model was as unsure as if it picked between 5 equally likely tokens each time."],
  ["Entropy", "is how unsure the model was just before each token."],
].map(([term, text]) => el("p", {}, el("b", {}, term), ` ${text}`)), el("p", {}, "All of them come from the model's own probabilities, before temperature and the other settings. Template tokens, given tokens and the end token do not count towards the averages of a reply."));
