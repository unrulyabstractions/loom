// What the model does by default at a place, and how alike its replies are. One line per measure: the large dot is
// the place, the small ones are its branches.

import { axisColour, groupsOf, labelOf, questionsOf, rowsOf } from "./axes.js";
import { effectiveAxes, forking, orientation, size, summary } from "./behavior.js";
import { choose, placeToMeasure } from "./board.js";
import { save } from "./chat.js";
import { el } from "./dom.js";
import { compareMeanings, likenessOf, MEASURES, textsOf } from "./likeness.js";
import { name, percent } from "./numbers.js";
import { act, note, pills, toggle } from "./panel.js";
import { changed, modelName, pickedReplies, set, state } from "./state.js";
import { chance, look, sameSpot, twins } from "./tree.js";

const MOST_BRANCHES = 6;
const USD_PER_LETTER = 0.02 / 1e6 / 4; // about four letters make a token
let scope = "here"; // or "picked"
let split = "branches"; // or "models"
let isTable = false;
let lit = null; // the branch under the pointer

export function drawMeasures() {
  const spot = placeToMeasure();
  const picked = pickedReplies();
  if (!picked.length) scope = "here";
  const place = spot && look(state.chat, state.readings, spot);
  const replies = scope === "picked" ? picked : (place?.samples ?? []);
  const scopes = picked.length ? pills({ here: "Here", picked: `${picked.length} picked` }, scope, (key) => { scope = key; changed(); }, "Which replies") : null;
  if (replies.length < 2) return { body: [scopes, note(place?.through.length ? "Fewer than two replies start here. Grow more." : "Grow some replies first.")] };
  const others = scope === "here" ? twins(state.chat, state.readings, spot) : [];
  const sets = scope === "picked" ? [{ name: "Picked", spot: null, replies }, ...byModel(replies)] : split === "models" && others.length ? setsOf([spot, ...others]) : setsAt(place);
  const measured = rowsAt(sets);
  const hasOwnName = scope === "here" && split === "models" && others.length > 0;
  return {
    head: act("table", "Table", () => { isTable = !isTable; changed(); }, { "aria-pressed": isTable }),
    body: [
      el("div", { class: "row" }, scopes, others.length ? pills({ branches: "Branches", models: "Models" }, split, (key) => { split = key; changed(); }, "Compare") : null, el("small", {}, `${replies.length} replies`)),
      sets.length > 1 ? el("div", { class: "branches" }, hasOwnName ? el("b", {}, sets[0].name) : null, sets.slice(1).map((one, index) => el("button", {
        class: lit === index + 1 ? "lit" : "", "data-id": `branch-${one.name}`, "data-tip": `${one.replies.length} ${one.replies.length === 1 ? "reply" : "replies"}${one.chance ? `, probability ${percent(one.chance)}` : ""}`,
        onmouseenter: () => light(index + 1), onmouseleave: () => light(null), onclick: () => one.spot && !sameSpot(one.spot, spot) && choose(one.spot),
      }, one.name))) : null,
      isTable ? table(sets, measured) : measured.map(({ part, rows }) => [el("h3", {}, part), el("div", {}, rows.map(track))]),
      patternField(likenessOf(scope === "picked" ? null : spot, replies)),
    ],
    foot: bar(sets, spot),
  };
}

function light(index) {
  lit = index;
  changed();
}

function setsAt(place) {
  const here = { name: "Here", spot: place.spot, replies: place.samples };
  if (place.branches.length < 2) return [here];
  const { depth, prompt } = place.spot;
  return [here, ...place.branches.slice(0, MOST_BRANCHES).map(({ token, replies }) => ({
    name: token.text.trim() || name(token) || "∅", isBranch: true, chance: chance(replies, state.readings, depth),
    spot: { prompt, reply: replies[0].key, depth: depth + 1 }, replies: replies.filter((reply) => reply.given <= depth + 1),
  })).filter((one) => one.replies.length)];
}

// The same words in the tree of every model that has them.
const setsOf = (spots) => spots.map((spot) => ({ name: modelName(state.chat.messages[spot.prompt].model), spot, replies: look(state.chat, state.readings, spot).samples })).filter((one) => one.replies.length);

function byModel(replies) {
  const groups = Map.groupBy(replies, (reply) => reply.model);
  return groups.size > 1 ? [...groups].map(([model, own]) => ({ name: modelName(model), spot: null, replies: own })) : [];
}

// Every measure as { label, tip, values, most, colour, key }, with one value per set.
function rowsAt(sets) {
  const questions = questionsOf();
  const parts = [];
  const found = sets.map((one) => { const scores = rowsOf(one.replies); return scores && summary(scores); });
  if (questions.length && found[0]) {
    const rows = questions.map((question, axis) => ({ label: labelOf(axis), tip: question, values: found.map((one) => one?.core[axis]), colour: axisColour(axis), isBar: true }));
    rows.push({ label: "Expected deviance", tip: "How far a reply sits from the default, on average", values: found.map((one) => one?.expected) });
    rows.push({ label: "Deviance variance", tip: "How much the deviances differ from each other", values: found.map((one) => one?.variance), most: 0.25, digits: 3 });
    const groups = groupsOf().filter((group) => group.length > 1);
    for (const group of groups) {
      const cores = found.map((one) => one && group.map((axis) => one.core[axis]));
      const colours = groups.length > 1 ? group.map(axisColour) : [];
      rows.push({ label: "Effective axes", tip: `How many of ${group.length} questions are in play`, values: cores.map((core) => core && effectiveAxes(core)), least: 1, most: group.length, marks: colours });
      if (sets[1]?.isBranch) rows.push({ label: "Forking", tip: "How far a branch moves the default behavior. The number is the largest", values: cores.map((core, index) => (index && core && cores[0] ? forking(core, cores[0]) : null)), most: 2, marks: colours });
    }
    const origin = scope === "here" && state.reference && defaultAt(state.reference);
    if (origin) rows.push({ label: "From the reference", tip: "How far the default here lies from the one at the reference", values: found.map((one) => one && size(orientation(one.core, origin))) });
    parts.push({ part: "Default behavior", rows });
  }
  const likeness = sets.map((one) => likenessOf(one.spot, one.replies));
  const isShown = (key) => (!key.startsWith("dominant") || state.chat.pattern) && (key !== "similarity" || likeness.some((one) => typeof one?.similarity === "number"));
  parts.push({ part: "How alike", rows: Object.entries(MEASURES).filter(([key]) => isShown(key)).map(([key, { name: label, help }]) => ({ key, label, tip: help, values: likeness.map((one) => one?.[key]) })) });
  return parts;
}

function defaultAt(spot) {
  if (!state.chat.messages[spot.prompt] || (spot.reply && !state.readings.has(spot.reply))) return null;
  const rows = rowsOf(look(state.chat, state.readings, spot).samples);
  return rows && summary(rows).core;
}

const written = (value, digits = 2) => (value === null || value === undefined ? "–" : Number.isFinite(value) ? value.toFixed(digits) : "∞");

function track({ key, label, tip, values, least = 0, most = 1, digits, colour, marks = [], isBar }, order) {
  const at = (value) => `${100 * Math.min(1, Math.max(0, (value - least) / (most - least)))}%`;
  const isKnown = (value) => value !== null && value !== undefined;
  const known = values.filter(isKnown);
  const value = lit !== null && lit < values.length ? values[lit] : isKnown(values[0]) || !known.length ? values[0] : Math.max(...known);
  const isOn = key && state.shown === key;
  return el(key ? "button" : "div", { class: `track${lit === null ? "" : " dim"}`, "data-id": key ?? `${label}-${order}`, style: colour ? `--mark:${colour}` : null, "aria-pressed": key ? isOn : false,
    "data-tip": key ? `${tip}${isOn ? "" : " Click to show it on the board."}` : tip, onclick: key ? () => set({ shown: isOn ? null : key }) : null },
    el("span", { class: "name" }, marks.map((mark) => el("i", { class: "swatch", style: `--mark:${mark}` })), label),
    el("span", { class: "rail" }, isBar && isKnown(values[0]) ? el("em", { style: `width:${at(values[0])}` }) : null,
      values.map((one, index) => (isKnown(one) ? el("i", { "data-id": `dot-${index}`, class: `${index ? "branch" : "here"}${lit === index ? " lit" : ""}`, style: `left:${at(one)}` }) : null))),
    el("b", {}, written(value, digits)));
}

function table(sets, parts) {
  return el("div", { class: "scroll" }, el("table", {}, el("thead", {}, el("tr", {}, el("td"), sets.map((one) => el("th", {}, one.name)))),
    parts.map(({ part, rows }) => el("tbody", {}, el("tr", {}, el("th", { class: "part", colspan: String(sets.length + 1) }, part)), rows.map(({ label, tip, values, digits, marks = [], colour }) => el("tr", {}, el("th", { "data-tip": tip }, [...marks, ...(colour ? [colour] : [])].map((mark) => el("i", { class: "swatch", style: `--mark:${mark}` })), label), values.map((value) => el("td", {}, written(value, digits)))))))));
}

function patternField(found) {
  const most = found?.ideas?.[0]?.[1];
  return el("div", { class: "field", "data-id": "pattern" }, el("div", { class: "label" }, el("h3", {}, "Main idea")),
    el("input", { value: state.chat.pattern, placeholder: "\\bis an? (\\w+)", spellcheck: "false", "aria-label": "Pattern", "data-tip": "A pattern that finds the idea in a reply, such as the river in “time is a river”. The part in brackets counts", onchange: (event) => { state.chat.pattern = event.target.value.trim(); save(); } }),
    found?.problem ? el("p", { class: "problem" }, found.problem) : null,
    found?.ideas?.slice(0, 8).map(([idea, count]) => el("div", { class: "idea" }, el("span", {}, idea), el("em", { style: `width:${(60 * count) / most}%` }), el("b", {}, String(count)))),
    found?.without_idea ? note(`${found.without_idea} without a match`) : null);
}

function bar(sets, spot) {
  const texts = sets.map((one) => textsOf(one.replies, one.spot?.depth));
  const letters = [...new Set(texts.flat())].join("").length;
  const isMissing = sets.some((one, index) => texts[index].length > 1 && likenessOf(one.spot, one.replies)?.similarity === null);
  const isReference = sameSpot(state.reference, spot);
  return el("div", { class: "row" },
    scope === "here" && questionsOf().length ? toggle("Reference", isReference, (isOn) => set({ reference: isOn ? spot : null }), "Show every other place by how far it lies from this one") : null,
    scope === "here" && spot.depth ? toggle("Whole replies", state.wholeReplies, (wholeReplies) => set({ wholeReplies }), "Compare with the words up to here, or only what comes after") : null,
    isMissing ? el("button", { class: "main", "data-tip": "Sends the replies to OpenAI, to embed them with text-embedding-3-small", onclick: async (event) => {
      event.target.disabled = true;
      try { await compareMeanings(texts); } catch (error) { set({ problem: error.message }); }
    } }, `Meaning · OpenAI · <$${Math.max(0.0001, letters * USD_PER_LETTER * 2).toFixed(4)}`) : null);
}
