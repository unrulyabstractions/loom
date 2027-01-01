// The dock: which model writes, how many replies, and the panels. The corners hold what is needed less.

import { fitAll, growHere, zoom } from "./board.js";
import { unjudged } from "./axes.js";
import { formOf, staysIn } from "./chat.js";
import { $, el, icon, patch } from "./dom.js";
import { startNew } from "./library.js";
import { act, isOpen, togglePanel } from "./panel.js";
import { bits, currentModel, isBusy, isEmpty, modelName, set, signature, state } from "./state.js";
import { atPrompt, messagesUnder, placeIn, twins } from "./tree.js";
import { send, typing } from "./typing.js";
import { stop } from "./write.js";

const MOST_REPLIES = 50;
const MOST_TOKENS = 65536;
const PANELS = { read: "Read", questions: "Behavior", measures: "Measures", map: "Map" };

const opener = (name, label, more = "") => el("button", { class: `icon ${more}`, "data-panel": name, "aria-pressed": isOpen(name), "aria-label": label, "data-tip": label, onclick: () => togglePanel(name) }, icon(name));

export function drawDock() {
  const model = currentModel();
  if (!model) return;
  const count = (by) => set({ settings: { ...state.settings, replies: Math.min(MOST_REPLIES, Math.max(1, state.settings.replies + by)) } });
  const hasText = Boolean(typing.textContent);
  const isIdle = !model.ready || (isEmpty() && !hasText);
  const isOther = state.spot && state.chat.messages[state.spot.prompt] && !staysIn(state.chat, state.spot);
  patch($("#dock"),
    el("button", { class: "model", "data-panel": "models", "aria-expanded": isOpen("models"), onclick: () => togglePanel("models") }, el("i"), el("span", {}, model.family), el("b", {}, model.stage), bits() < model.precisions[0] ? el("small", {}, "4-bit") : null),
    el("div", { class: "stepper", "data-tip": "Replies at a time" }, el("button", { "aria-label": "Fewer", onclick: () => count(-1) }, icon("minus")),
      el("input", { value: String(state.settings.replies), inputmode: "numeric", "aria-label": "Replies at a time", onchange: (event) => { const replies = Math.round(Number(event.target.value)); if (replies >= 1) set({ settings: { ...state.settings, replies: Math.min(MOST_REPLIES, replies) } }); else event.target.value = state.settings.replies; } }),
      el("button", { "aria-label": "More", onclick: () => count(1) }, icon("plus"))),
    el("label", { class: "stepper length", "data-tip": "The most tokens in a reply" },
      el("input", { value: String(state.settings.max_tokens), inputmode: "numeric", "aria-label": "Most tokens in a reply", onchange: (event) => { const most = Math.round(Number(event.target.value)); if (most >= 1 && most <= MOST_TOKENS) set({ settings: { ...state.settings, max_tokens: most } }); else event.target.value = state.settings.max_tokens; } }),
      el("small", {}, "tokens")),
    isBusy() ? el("button", { class: "main grow", "data-id": "stop", onclick: stop }, icon("stop"), "Stop")
      : el("button", { class: "main grow", "data-id": "grow", disabled: isIdle, "data-tip": isOther ? `Enter. ${modelName(signature())} gets a tree of its own` : "Enter", onclick: () => (hasText ? send() : growHere()) }, icon("grow"), "Grow"),
    el("span", { class: "gap" }),
    Object.entries(PANELS).map(([name, label]) => opener(name, label, name === "questions" && unjudged().length ? "waits" : "")));
  patch($("#top-left"), opener("library", "Trees and prompts", "square"), act("plus", "New tree", startNew, { class: "icon square", disabled: isEmpty() }));
  patch($("#top-right"), opener("tune", "Settings", "square"));
  $("#zoom").hidden = isEmpty();
  patch($("#zoom"), act("minus", "Zoom out", () => zoom(0.8)), act("fit", "Fit", () => fitAll(0.08, true)), act("plus", "Zoom in", () => zoom(1.25)));
  drawStages();
}

// One button per model that has a tree here. It goes to the same words in the tree of that model.
function drawStages() {
  const roots = messagesUnder(state.chat, null, "user").filter((root) => root.model);
  const models = [...new Set(roots.map((root) => root.model))];
  const spot = placeIn(state.chat, state.spot);
  const here = spot && formOf(state.chat, spot.prompt).model;
  $("#stages").hidden = models.length < 2;
  patch($("#stages"), models.map((model) => el("button", { "aria-pressed": Boolean(state.spot) && model === here, onclick: () => {
    if (model !== here) set({ spot: twins(state.chat, state.readings, spot).find((twin) => state.chat.messages[twin.prompt].model === model) ?? atPrompt(roots.find((root) => root.model === model).key) });
    else set({ spot });
    requestAnimationFrame(() => requestAnimationFrame(() => fitAll()));
  } }, modelName(model))));
}
