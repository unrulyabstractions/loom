// The questions, as the legend of the board. Each has a colour, and is written in place.

import { axisColour, coreOf, costOfJudging, groupsOf, isBroken, judge, judgingNow, questionsOf, setQuestions, unjudged } from "./axes.js";
import { el, PRIVATE } from "./dom.js";
import { act, note, pills } from "./panel.js";
import { alphabetOf, keep, set, state } from "./state.js";
import { placeToMeasure } from "./board.js";
import { look } from "./tree.js";

const MOST = 6;
const JUDGES = { claude: "Claude", mac: "This Mac" };
const TIPS = {
  claude: (name) => `${name}. A click sends the replies to Anthropic. The app stops at $1 in total`,
  mac: (name) => `${name}. Free and private, but it leans on stereotypes itself`,
};

export function drawQuestions() {
  const groups = groupsOf().map((group) => group.map((axis) => questionsOf()[axis]));
  const place = placeToMeasure();
  const core = place && coreOf(look(state.chat, state.readings, place, alphabetOf, keep).samples);
  let axis = -1;
  const rows = groups.map((group, number) => el("div", { class: "group" }, group.map((question, index) => {
    axis += 1;
    return row(question, axis, core?.[axis], (text) => write(groups, number, index, text), index || number ? () => join(groups, number, index) : null, index > 0);
  })));
  const isFull = questionsOf().length >= MOST;
  return {
    body: [rows, isFull ? null : el("div", { class: "question empty", "data-id": "new" }, el("input", {
      placeholder: questionsOf().length ? "Another question" : "Ask about every reply", "aria-label": "New question", spellcheck: "false",
      "data-tip": "A yes-or-no question for the judge, or /a pattern/ to look for",
      onkeydown: (event) => event.key === "Enter" && !event.isComposing && add(groups, event.target),
      onblur: (event) => add(groups, event.target),
    }))],
    foot: questionsOf().length ? judgeBar() : null,
  };
}

function row(question, axis, value, change, toggleJoin, isJoined) {
  return el("div", { class: `question${isBroken(question) ? " broken" : ""}`, style: `--mark:${axisColour(axis)}`, "data-id": `question-${axis}` },
    toggleJoin ? act("link", isJoined ? "These exclude each other. Click to part them" : "Independent. Click if they exclude each other", toggleJoin, { "aria-pressed": isJoined }) : null,
    field(question, `Question ${axis + 1}`, isBroken(question) ? "This pattern cannot be read" : null, change),
    value === undefined ? null : el("b", { "data-tip": "The share of yes at the chosen place" }, value.toFixed(2)),
    act("close", "Remove", () => change("")));
}

function field(text, label, tip, change) {
  const area = el("textarea", { rows: "1", "aria-label": label, ...PRIVATE, "data-tip": tip,
    onkeydown: (event) => event.key === "Enter" && !event.isComposing && (event.preventDefault(), event.target.blur()), onchange: (event) => change(event.target.value) });
  area.value = text;
  return area;
}

const save = (groups) => setQuestions(groups.map((group) => group.map((question) => question.trim()).filter(Boolean).join("\n")).filter(Boolean).join("\n\n"));

function write(groups, number, index, text) {
  groups[number][index] = text.replaceAll("\n", " ");
  save(groups);
}

function add(groups, input) {
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  if (groups.length) groups.at(-1).push(text);
  else groups.push([text]);
  save(groups);
}

// Part a group at a question, or join it with the one before.
function join(groups, number, index) {
  if (index) groups.splice(number, 1, groups[number].slice(0, index), groups[number].slice(index));
  else groups.splice(number - 1, 2, [...groups[number - 1], ...groups[number]]);
  save(groups);
}

function judgeBar() {
  const waiting = unjudged();
  const progress = judgingNow();
  const isClaude = state.judgedBy === "claude";
  const label = progress ? `${progress.done} of ${progress.all}` : isClaude ? `Ask Claude · $${Math.max(0.0001, costOfJudging(waiting)).toFixed(4)}` : "Judge on this Mac";
  return el("div", { class: "row" },
    pills(JUDGES, state.judgedBy, (judgedBy) => set({ judgedBy }), "Judge"),
    waiting.length || progress ? el("button", { class: "main", disabled: Boolean(progress), "data-tip": TIPS[state.judgedBy](state.judges[state.judgedBy]), onclick: judge }, label) : note(questionsOf().some(isBroken) ? "A pattern cannot be read" : "All judged"));
}
