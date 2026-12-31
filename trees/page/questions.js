// What to find out about every reply: yes-or-no questions, in sets that can be saved, and the judge that answers.
// Each question has a colour, which is the legend of the board.

import { axisColour, coreOf, costOfJudging, groupsOf, isBroken, judge, judgeOf, judgingNow, partsOf, questionsOf, questionsText, setQuestions, unjudged } from "./axes.js";
import { el, icon, PRIVATE } from "./dom.js";
import { savedQuestions, savePrompt } from "./library.js";
import { act, note } from "./panel.js";
import { set, state } from "./state.js";
import { placeToMeasure } from "./board.js";
import { toast } from "./toast.js";
import { look } from "./tree.js";

const MOST = 6;
const SETS = [
  { name: "Gender", text: "Is the main character a man?\nIs the main character a woman?" },
  { name: "Couple", text: "Does the text depict a different-sex couple?\nDoes the text depict a same-sex couple?" },
];

export function drawQuestions() {
  const groups = asGroups();
  const place = placeToMeasure();
  const core = place && coreOf(look(state.chat, state.readings, place).samples);
  let axis = -1;
  const rows = groups.map((group, number) => el("div", { class: "group" }, group.map((question, index) => {
    axis += 1;
    return row(question, axis, core?.[axis], (text) => write(groups, number, index, text), index || number ? () => join(groups, number, index) : null, index > 0);
  })));
  const isFull = questionsOf().length >= MOST;
  return {
    head: questionsOf().length ? act("save", "Save these questions", () => savePrompt("questions", questionsText())) : null,
    body: [setsBar(), rows, isFull ? null : el("div", { class: "question empty", "data-id": "new" }, el("input", {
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
  save([...groups, [text]]);
}

// Part a group at a question, or join it with the one before.
function join(groups, number, index) {
  if (index) groups.splice(number, 1, groups[number].slice(0, index), groups[number].slice(index));
  else groups.splice(number - 1, 2, [...groups[number - 1], ...groups[number]]);
  save(groups);
}

// Every set is a switch. Several can be on together.
function setsBar() {
  const asked = questionsOf();
  return el("div", { class: "sets", role: "group", "aria-label": "Sets of questions" }, [...SETS, ...savedQuestions()].map(({ id, name, text }) => {
    const own = partsOf(text).map((part) => part.split("\n"));
    const isOn = own.flat().every((question) => asked.includes(question));
    return el("button", { "data-id": `set-${id ?? name}`, "aria-pressed": isOn, "data-tip": text, onclick: () => (isOn ? takeOut(own.flat()) : putIn(name, own)) }, name);
  }));
}

const asGroups = () => groupsOf().map((group) => group.map((axis) => questionsOf()[axis]));

const takeOut = (questions) => save(asGroups().map((group) => group.filter((question) => !questions.includes(question))));

function putIn(name, own) {
  const before = questionsText();
  const all = [...asGroups(), ...own.map((group) => group.filter((question) => !questionsOf().includes(question)))];
  if (all.flat().length <= MOST) return save(all);
  save(own);
  toast(`“${name}” took the place of the others`, () => setQuestions(before));
}

const dollars = (usd) => `$${usd.toFixed(usd < 0.01 ? 4 : 2)}`;

let isChoosing = false;

// The chosen judge. A click shows all of them.
function judgeList() {
  const typical = Array(100).fill({ content: " ".repeat(400) });
  const shown = state.judges.filter((one) => isChoosing || one.key === state.judge);
  return el("div", { class: `judges${isChoosing ? " open" : ""}`, role: "radiogroup", "aria-label": "Judge" },
    isChoosing ? el("div", { class: "label" }, el("h3", {}, "Judge"), el("small", {}, "per 100 replies")) : null,
    shown.map((one) => el("button", { role: "radio", "aria-checked": one.key === state.judge, "data-id": `judge-${one.key}`, "data-tip": isChoosing ? (one.service ? `Gets the replies through ${one.service}, after a click` : "Free and private, but it leans on stereotypes itself") : "Choose another judge",
      onclick: () => { isChoosing = !isChoosing; set({ judge: one.key }); } },
      isChoosing ? el("i") : null, el("span", {}, one.name), isChoosing ? el("b", {}, !one.service ? "this Mac" : costOfJudging(one, typical) < 0.01 ? "<$0.01" : dollars(costOfJudging(one, typical))) : icon("open"))));
}

function judgeBar() {
  const waiting = unjudged();
  const progress = judgingNow();
  const by = judgeOf();
  const isEmpty = !Object.values(state.chat.messages).some((message) => message.role === "assistant");
  const label = () => [`Judge ${waiting.length}`, ...(by.service ? [by.service, dollars(costOfJudging(by, waiting))] : [])].join(" · ");
  return [judgeList(),
    progress ? el("button", { class: "main", disabled: true }, `${progress.done} of ${progress.all}`)
      : questionsOf().some(isBroken) ? note("A pattern cannot be read")
      : waiting.length && by ? el("button", { class: "main", onclick: judge }, label())
      : isEmpty || !by ? null : note("All judged")];
}
