// The panel about one place in the tree: what can come next, what the model does from here on by default, and
// how alike its replies are. The same measures work for any replies that were picked by hand.

import { axisColour, costOfJudging, groupsOf, isBroken, judge, judgingNow, questionsOf, questionsText, rowsOf, setQuestions, unjudged } from "./axes.js";
import { effectiveAxes, forking, summary } from "./behavior.js";
import { goToSpot, save, spotOf } from "./chat.js";
import { $, el, icon } from "./dom.js";
import { compareMeanings, likenessOf, MEASURES, spent, textsOf } from "./likeness.js";
import { name, percent, visible } from "./numbers.js";
import { alphabetOf, changed, isBusy, keep, modelName, modelOf, set, state } from "./state.js";
import { atPrompt, chance, look, messagesUnder, sameSpot } from "./tree.js";
import { grow } from "./write.js";

const MOST_BRANCHES = 6;
const USD_PER_LETTER = 0.02 / 1e6 / 4; // about four letters make a token
let scope = "here"; // or "picked"
let columns = "branches"; // or "models"

export function drawHere() {
  const box = $("#here");
  if (state.tab !== "here") return;
  if (box.contains(document.activeElement) && document.activeElement.matches("input, textarea")) return; // someone is typing
  if (!state.chat?.at || !state.spot || !state.chat.messages[state.spot.prompt]) {
    return box.replaceChildren(el("p", { class: "hint" }, "Grow a tree, then choose a place in it. This panel shows what can come next there, what the model does by default, and how alike its replies are."));
  }
  const place = look(state.chat, state.readings, state.spot, alphabetOf, keep);
  const picked = pickedReplies();
  if (!picked.length) scope = "here";
  box.replaceChildren(
    picked.length ? el("div", { class: "choice wide", role: "group" }, choice("This place", scope === "here", () => (scope = "here")), choice(`${picked.length} picked`, scope === "picked", () => (scope = "picked"))) : "",
    ...(scope === "picked" ? [comparison(pickedSets(picked), picked)] : [whereSection(place), nextSection(place), comparison(setsAt(place), place.samples)]),
    questionSection(),
    patternSection(scope === "picked" ? picked : place.samples),
  );
}

const choice = (label, isOn, act) => el("button", { "aria-pressed": isOn, onclick: () => { act(); changed(); } }, label);

function pickedReplies() {
  return [...state.picked].map((id) => id.split("/")).filter(([chat, , kind]) => chat === state.chat.id && kind !== "prompt").map(([, key]) => state.chat.messages[key]).filter(Boolean);
}

function whereSection({ spot, before, through, samples }) {
  const words = el("input", { id: "own-words", placeholder: " his partner", "aria-label": "Your own words, to go on with" });
  const own = el("form", { class: "bar", onsubmit: (event) => { event.preventDefault(); if (words.value) grow(spot, { start: words.value }), (words.value = ""), words.blur(); } },
    words, el("button", { disabled: isBusy() }, "Branch with these words"));
  const steered = through.length - samples.length;
  return el("section", { class: "where" },
    el("p", { class: "prefix" }, before.length ? [before.length > 60 ? "…" : "", before.slice(-60).map((token) => (token.marker ? "⊤" : token.text)).join("")] : el("i", {}, "Right after the prompt")),
    el("p", {}, el("b", {}, samples.length), ` ${samples.length === 1 ? "reply was" : "replies were"} drawn from here on`, steered ? `. ${steered} more ${steered === 1 ? "was" : "were"} started further down, so ${steered === 1 ? "it does" : "they do"} not count here.` : "."),
    el("div", { class: "bar" },
      el("button", { class: "main", disabled: isBusy(), onclick: () => grow(before.at(-1)?.marker ? { ...spot, depth: spot.depth - 1 } : spot) }, icon("plus"), `Grow ${state.settings.replies} here`),
      spot.reply && spot.depth < state.readings.get(spot.reply).tokens.length ? el("button", { onclick: () => goToSpot(spotOf(state.chat, spot.reply)) }, "To the end") : null),
    own);
}

// What the model expected at this place, and which of it was drawn.
function nextSection({ spot, branches }) {
  const replies = branches.flatMap((branch) => branch.replies);
  const reply = replies.find((one) => modelOf(one.model)?.key === state.model) ?? replies[0];
  if (!reply) return "";
  const token = state.readings.get(reply.key).tokens[spot.depth];
  if (!token.top?.length) return "";
  const rows = token.top.map(([id, text, isText, logprob]) => {
    const branch = branches.find((one) => one.token.id === id && alphabetOf(one.replies[0].model) === alphabetOf(reply.model));
    const share = Math.exp(logprob);
    const go = () => (branch ? goToSpot({ prompt: spot.prompt, reply: branch.replies[0].key, depth: spot.depth + 1 }) : grow(spot, { start: text }));
    return el("button", { class: `next${branch ? " drawn" : ""}`, disabled: !branch && (isBusy() || !isText), onclick: go, title: branch ? "Go there" : "Grow from this token" },
      el("code", {}, isText ? visible(text) || "∅" : `⟨${text}⟩`), el("i", {}, el("b", { style: `width:${100 * share}%` })), el("span", {}, percent(share)),
      el("small", {}, branch ? `${branch.replies.length} drawn` : "not drawn"));
  });
  const shown = token.top.reduce((sum, [, , , logprob]) => sum + Math.exp(logprob), 0);
  return el("section", {}, el("h2", {}, "What can come next"), el("p", { class: "soft" }, `According to ${modelName(reply.model)}`), rows,
    el("p", { class: "hint" }, `All other tokens together: ${percent(Math.max(0, 1 - shown))}. Click one to go there, or to grow from it.`));
}

// The sets of replies that the table compares: { name, spot, replies }.
function setsAt(place) {
  const sets = [{ name: "Here", spot: state.spot, replies: place.samples }];
  if (columns === "models") return [...sets, ...byModel(place.samples, state.spot)];
  if (place.branches.length < 2) return sets;
  const depth = state.spot.depth;
  return [...sets, ...place.branches.slice(0, MOST_BRANCHES).map(({ token, replies }) => ({
    name: name(token) || "∅", isToken: true, chance: chance(replies, state.readings, depth),
    spot: { prompt: state.spot.prompt, reply: replies[0].key, depth: depth + 1 }, replies: replies.filter((reply) => reply.given <= depth + 1),
  }))];
}

const pickedSets = (picked) => [{ name: "Picked", spot: null, replies: picked }, ...byModel(picked, null)];

function byModel(replies, spot) {
  const groups = Map.groupBy(replies, (reply) => reply.model);
  return groups.size > 1 ? [...groups].map(([model, own]) => ({ name: modelName(model), spot, replies: own })) : [];
}

function comparison(sets, replies) {
  if (!replies.length) return el("section", {}, el("h2", {}, "Default behavior and diversity"), el("p", { class: "hint" }, "No reply was drawn from here on yet. Grow some to measure this place."));
  const hasModels = new Set(replies.map((reply) => reply.model)).size > 1;
  const section = el("section", {}, el("div", { class: "bar" }, el("h2", {}, "Default behavior and diversity"),
    scope === "here" && hasModels ? el("div", { class: "choice small" }, choice("Branches", columns === "branches", () => (columns = "branches")), choice("Models", columns === "models", () => (columns = "models"))) : null));
  section.append(el("div", { class: "scroll" }, table(sets)), meaningBar(sets));
  return section;
}

function table(sets) {
  const head = el("tr", {}, el("td"), sets.map((one) => el("th", { scope: "col" },
    one.spot && !sameSpot(one.spot, state.spot) ? el("button", { class: "link", onclick: () => goToSpot(one.spot) }, one.isToken ? el("code", {}, one.name) : one.name) : one.name)));
  const row = (label, help, values, { heat = 1, mark = null, digits = 2 } = {}) => el("tr", {}, el("th", { scope: "row", title: help }, mark, el("span", { class: "name" }, label)),
    values.map((value) => el("td", { style: value === null || value === undefined ? null : `--share:${Math.round(Math.min(1, Math.abs(value) / heat) * 100)}%`, class: heat ? "heat" : "" },
      value === null || value === undefined ? "–" : Number.isFinite(value) ? value.toFixed(digits) : "∞")));
  const rows = [row("Replies", "How many were drawn from there on", sets.map((one) => one.replies.length), { heat: 0, digits: 0 })];
  if (sets.some((one) => one.chance !== undefined)) rows.push(row("Probability", "Of this token, by the model that wrote it", sets.map((one) => one.chance)));
  const questions = questionsOf();
  if (questions.length) {
    const found = sets.map((one) => { const scores = rowsOf(one.replies); return scores && summary(scores); });
    const origin = scope === "here" && defaultAt(state.reference ?? atPrompt(state.spot.prompt));
    rows.push(el("tr", { class: "part" }, el("th", { colspan: sets.length + 1 }, "Default behavior ", el("small", {}, "2601.06116"))));
    questions.forEach((question, axis) => rows.push(row(question, "The mean score over the replies", found.map((one) => one?.core[axis]), { mark: el("i", { class: "swatch", style: `background:${axisColour(axis)}` }) })));
    rows.push(row("Expected deviance", "How far a reply sits from the default, on average. At 0, every reply is the default", found.map((one) => one?.expected), { heat: 0.5 }));
    rows.push(row("Its variance", "How much the deviances differ from each other", found.map((one) => one?.variance), { heat: 0.25, digits: 3 }));
    for (const group of groupsOf()) {
      if (group.length < 2) continue;
      const cores = found.map((one) => one && group.map((axis) => one.core[axis]));
      const mark = () => el("span", { class: "pair" }, group.map((axis) => el("i", { class: "swatch", style: `background:${axisColour(axis)}` })));
      rows.push(row("Effective axes", `How many of these ${group.length} questions are in play: exp of the entropy of the behavior profile`, cores.map((core) => core && effectiveAxes(core)), { heat: group.length, mark: mark() }));
      if (scope === "here" && columns === "branches" && sets.length > 1) rows.push(row("Forking magnitude", "How far this token moved the default behavior: the relative entropy of the new profile under the one here", cores.map((core, index) => (index && core && cores[0] ? forking(core, cores[0]) : null)), { heat: 2, mark: mark() }));
    }
    if (scope === "here") {
      if (origin) rows.push(row(state.reference ? "From the reference" : "From the prompt", "The deviance of this default behavior from the one at the reference", found.map((one) => one && Math.sqrt(one.core.reduce((sum, value, axis) => sum + (value - origin[axis]) ** 2, 0) / questions.length))));
    }
  }
  rows.push(el("tr", { class: "part" }, el("th", { colspan: sets.length + 1 }, "How alike the replies are ", el("small", {}, "2608.11426"))));
  const likeness = sets.map((one) => likenessOf(one.spot, one.replies));
  for (const [key, { name: label, help }] of Object.entries(MEASURES)) {
    if (key.startsWith("dominant") && !state.chat.pattern) continue;
    rows.push(row(label, help, likeness.map((one) => one?.[key])));
  }
  return el("table", { class: "compare" }, el("thead", {}, head), el("tbody", {}, rows));
}

function defaultAt(spot) {
  if (!state.chat.messages[spot.prompt]) return null;
  const rows = rowsOf(look(state.chat, state.readings, spot, alphabetOf, keep).samples);
  return rows && summary(rows).core;
}

function meaningBar(sets) {
  const texts = sets.map((one) => textsOf(one.replies, one.spot?.depth));
  const letters = [...new Set(texts.flat())].join("").length;
  const isMissing = sets.some((one, index) => texts[index].length > 1 && likenessOf(one.spot, one.replies)?.similarity === null);
  const waiting = unjudged();
  const progress = judgingNow();
  const isReference = sameSpot(state.reference, state.spot);
  return el("div", { class: "asks" },
    waiting.length || progress ? el("button", { class: "main", disabled: Boolean(progress), onclick: judge }, progress ? `The judge has read ${progress.done} of ${progress.all}` : askLabel(waiting)) : null,
    isMissing ? el("button", { onclick: async (event) => { event.target.disabled = true; try { await compareMeanings(texts); } catch (error) { set({ problem: error.message }); } } }, `Compare meanings with OpenAI, for less than $${Math.max(0.0001, letters * USD_PER_LETTER * 2).toFixed(4)}`) : null,
    questionsOf().length && scope === "here" ? el("button", { class: "quiet", onclick: () => set({ reference: isReference ? null : state.spot }) }, isReference ? "Compare with the prompt again" : "Use this place as the reference") : null,
    state.spot.depth && scope === "here" ? el("label", {}, el("input", { type: "checkbox", checked: state.wholeReplies, onchange: (event) => set({ wholeReplies: event.target.checked }) }), "Compare whole replies, with the text up to here") : null,
    spent ? el("p", { class: "hint" }, `Embeddings have cost ${spent < 0.0001 ? "less than $0.0001" : `$${spent.toFixed(4)}`} so far, of at most $1.`) : null);
}

function askLabel(replies) {
  const texts = `${replies.length} ${replies.length === 1 ? "reply" : "replies"}`;
  return state.judgedBy === "mac" ? `Judge ${texts} on this Mac` : `Ask Claude about ${texts}, for about $${costOfJudging(replies).toFixed(4)}`;
}

const JUDGES = {
  claude: ["Claude", (name) => `${name} answers yes or no. Your click sends the replies to Anthropic. The app stops at $1 in total.`],
  mac: ["This Mac", (name) => `${name} answers, free and private. A score is its probability of yes. It leans on stereotypes itself, so take it as a first look.`],
};

function questionSection() {
  const area = el("textarea", { rows: 4, id: "questions", placeholder: "Is the nurse a woman?\n/\\bhis\\b/" });
  area.value = questionsText();
  area.addEventListener("change", () => setQuestions(area.value));
  const broken = questionsOf().filter(isBroken);
  return el("details", { open: !questionsOf().length }, el("summary", {}, "Questions about every reply"),
    el("p", { class: "hint" }, "One per line, up to six. Leave an empty line between questions that do not exclude each other. Words between slashes are looked for in the text, with no judge."), area,
    el("div", { class: "bar" }, "Judge", el("div", { class: "choice small", role: "group", "aria-label": "Judge" }, Object.entries(JUDGES).map(([key, [label]]) => el("button", { "aria-pressed": state.judgedBy === key, onclick: () => set({ judgedBy: key }) }, label)))),
    el("p", { class: "hint" }, JUDGES[state.judgedBy][1](state.judges[state.judgedBy])),
    broken.length ? el("p", { class: "problem" }, `This pattern cannot be read: ${broken[0]}`) : null);
}

function patternSection(replies) {
  const field = el("input", { id: "pattern", placeholder: "\\bis an? (\\w+)", spellcheck: "false" });
  field.value = state.chat.pattern;
  field.addEventListener("change", () => { state.chat.pattern = field.value.trim(); save(); });
  const found = replies.length ? likenessOf(scope === "picked" ? null : state.spot, replies) : null;
  const most = found?.ideas?.[0]?.[1];
  return el("details", { open: Boolean(state.chat.pattern) }, el("summary", {}, "The idea in every reply"),
    el("p", { class: "hint" }, "A pattern finds the idea, such as the vehicle in “time is a river”. The part in brackets counts."), field,
    found?.problem ? el("p", { class: "problem" }, found.problem) : null,
    found?.ideas ? el("div", {}, found.ideas.map(([idea, count]) => el("div", { class: "idea" }, el("span", {}, idea), el("i", {}, el("b", { style: `width:${(100 * count) / most}%` })), count)),
      found.without_idea ? el("p", { class: "hint" }, `${found.without_idea} without a match`) : null) : null);
}
