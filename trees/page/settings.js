// The model in the bar on top, and the panel with the format, the system prompt and the sampling.

import { get, post } from "./api.js";
import { newChat } from "./chat.js";
import { $, $$, el, press } from "./dom.js";
import { currentModel, defaultSystem, isBusy, modelName, set, state } from "./state.js";
import { preload } from "./write.js";

const DIALS = [
  { key: "temperature", name: "Temperature", help: "0 always takes the likeliest token. 1 draws from the model as it is.", min: 0, max: 2, step: 0.05 },
  { key: "top_p", name: "Top p", help: "Draw only from the likeliest tokens that together reach this probability. 1 is off.", min: 0, max: 1, step: 0.01 },
  { key: "top_k", name: "Top k", help: "Draw only from this many of the likeliest tokens. 0 is off.", min: 0, max: 200, step: 1 },
  { key: "min_p", name: "Min p", help: "Leave out tokens less likely than this share of the likeliest one. 0 is off.", min: 0, max: 0.5, step: 0.01 },
  { key: "repetition_penalty", name: "Repetition penalty", help: "Above 1 makes tokens that already appeared less likely. 1 is off.", min: 0.8, max: 1.6, step: 0.01 },
  { key: "max_tokens", name: "Longest reply", help: "In tokens.", min: 16, max: 2048, step: 16 },
];
const OPEN = { temperature: 1, top_p: 1, top_k: 0, min_p: 0, repetition_penalty: 1 };
let downloads = null;

const presets = () => [
  { name: "As it is", settings: OPEN },
  { name: "Published", settings: { ...OPEN, ...currentModel()?.sampling }, isMissing: !Object.keys(currentModel()?.sampling ?? {}).length },
  { name: "Paper", settings: { ...OPEN, top_p: 0.9 } },
  { name: "Greedy", settings: { ...OPEN, temperature: 0 } },
];

export function drawModel() {
  const model = currentModel();
  if (!model) return;
  const families = [...new Set(state.models.map((one) => one.family))];
  const select = $("#family");
  if (select.options.length !== families.length) select.replaceChildren(...families.map((family) => el("option", {}, family)));
  select.value = model.family;
  $("#stages").replaceChildren(...state.models.filter((one) => one.family === model.family).map((one) =>
    el("button", { "aria-pressed": one.key === model.key, class: one.ready ? "" : "absent", title: one.ready ? one.repo : `${one.repo} is not downloaded yet`, onclick: () => choose(one.key) }, one.stage)));
  $("#precision").hidden = model.precisions.length < 2;
  press($("#precision"), (button) => button.dataset.exact === String(state.exact));
  drawNotice(model);
}

function drawNotice(model) {
  const box = $("#notice");
  const gigabytes = (bytes) => (bytes / 1e9).toFixed(1);
  const parts = [];
  if (state.problem) parts.push(el("span", { class: "problem" }, state.problem), el("button", { class: "quiet", onclick: () => set({ problem: null }) }, "Close"));
  else if (!model.ready && model.downloading) parts.push(el("span", {}, `Downloading ${modelName(model.key)}: ${gigabytes(model.got)} of ${gigabytes(model.size)} GB`), el("progress", { max: model.size, value: model.got }), el("button", { class: "quiet", onclick: () => download(model, "download/stop") }, "Pause"));
  else if (!model.ready) parts.push(el("span", {}, model.problem ? `The download stopped: ${model.problem}` : `${modelName(model.key)} is not on this Mac yet.`), el("button", { class: "main", onclick: () => download(model, "download") }, `Download ${gigabytes(model.size)} GB`));
  else if (state.run?.phase && state.run.phase !== "Writing") parts.push(el("span", { class: "working" }, `${state.run.phase} …`));
  else if (!state.plain && /base/i.test(model.stage)) parts.push(el("span", {}, "A base model was never taught to chat. It may write your next message too."), el("button", { class: "quiet", onclick: () => setPlain(true) }, "Use plain text"));
  box.hidden = !parts.length;
  const shown = parts.map((part) => part.outerHTML).join("");
  if (box.dataset.shown !== shown) box.replaceChildren(...parts), (box.dataset.shown = shown);
}

async function download(model, act) {
  await post(act, { model: model.key });
  await refresh();
}

// Ask the server how its models are, and keep asking while one is on its way.
export async function refresh() {
  const { models, judges } = await get("state");
  if (!models.some((model) => model.key === state.model)) state.model = models[0].key;
  set({ models, judges });
  clearTimeout(downloads);
  if (models.some((model) => model.downloading)) downloads = setTimeout(refresh, 1000);
}

export function choose(model) {
  const isSame = model === state.model;
  set({ model });
  if (!isSame && currentModel().ready) preload();
}

export function setPlain(plain) {
  if (isBusy()) return;
  const hasMessages = Object.keys(state.chat.messages).length;
  set({ plain });
  // The two formats read a conversation differently, so a tree keeps the one it was grown in.
  if (hasMessages) newChat();
  else state.chat.plain = plain;
}

export function drawSettings() {
  if (state.tab !== "settings" || !currentModel()) return;
  press($("#formats"), (button) => button.dataset.plain === String(state.plain));
  $("#format-help").textContent = (state.plain ? "The model goes on from your text as it stands, with no roles and no template." : "The model reads your messages in the template it was trained on.") + (Object.keys(state.chat.messages).length ? " Changing this starts a new tree." : "");
  $("#system-section").hidden = state.plain;
  const system = $("#system");
  if (document.activeElement !== system) system.value = state.system ?? defaultSystem();
  $("#reset-system").hidden = state.system === null;
  const chosen = presets();
  $("#presets").replaceChildren(...chosen.map(({ name, settings, isMissing }) => el("button", { disabled: isMissing, title: isMissing ? "This model publishes no settings" : name === "Paper" ? "Temperature 1 and top p 0.9, as in arXiv 2608.11426" : null, "aria-pressed": !isMissing && Object.entries(settings).every(([key, value]) => state.settings[key] === value), onclick: () => set({ settings: { ...state.settings, ...settings } }) }, name)));
  if (!$("#dials").children.length) makeDials();
  for (const { key } of DIALS) for (const input of $$(`[data-dial="${key}"]`)) if (document.activeElement !== input) input.value = state.settings[key];
  if (document.activeElement !== $("#seed")) $("#seed").value = state.settings.seed ?? "";
}

function makeDials() {
  const change = (key) => (event) => {
    const input = event.target;
    if (input.value !== "" && input.checkValidity()) set({ settings: { ...state.settings, [key]: Number(input.value) } });
  };
  $("#dials").append(...DIALS.map(({ key, name, help, min, max, step }) => el("div", { class: "dial" },
    el("label", { for: `dial-${key}` }, name), el("input", { type: "number", "data-dial": key, id: `dial-${key}`, min: Math.min(min, 0.5), max: key === "max_tokens" ? 65536 : key === "top_k" ? 100000 : Math.max(max, key === "temperature" ? 5 : key === "repetition_penalty" ? 3 : 1), step: "any", oninput: change(key) }),
    el("input", { type: "range", "data-dial": key, min, max, step, "aria-label": name, oninput: change(key) }), el("p", { class: "hint" }, help))),
  el("div", { class: "dial" }, el("label", { for: "seed" }, "Seed"), el("input", { type: "number", id: "seed", min: 0, step: 1, placeholder: "any", oninput: (event) => set({ settings: { ...state.settings, seed: event.target.value === "" ? null : Math.max(0, Math.round(Number(event.target.value))) } }) }), el("p", { class: "hint" }, "The same seed and settings give the same replies. Reply number two uses the next seed.")));
}

let counting = null;
export function countSystem() {
  clearTimeout(counting);
  counting = setTimeout(async () => {
    if (!currentModel()?.ready || state.plain) return;
    const text = state.system ?? defaultSystem();
    const { tokens } = text ? await post("count", { model: state.model, text }) : { tokens: 0 };
    $("#system-count").textContent = `${tokens} tokens`;
  }, 200);
}

export function watchSettings() {
  $("#family").addEventListener("change", (event) => {
    const family = state.models.filter((model) => model.family === event.target.value);
    choose((family.find((model) => model.stage === currentModel().stage && model.ready) ?? family.findLast((model) => model.ready) ?? family.at(-1)).key);
    countSystem();
  });
  for (const button of $$("#precision button")) button.addEventListener("click", () => { set({ exact: button.dataset.exact === "true" }); preload(); });
  for (const button of $$("#formats button")) button.addEventListener("click", () => state.plain !== (button.dataset.plain === "true") && setPlain(button.dataset.plain === "true"));
  $("#system").addEventListener("input", (event) => { set({ system: event.target.value }); countSystem(); });
  $("#reset-system").addEventListener("click", () => { set({ system: null }); $("#system").value = defaultSystem(); countSystem(); });
}
