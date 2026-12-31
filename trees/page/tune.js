// The settings of the model, and the notice about it: the model itself, its system prompt, and how tokens are drawn.

import { get, post } from "./api.js";
import { staysIn } from "./chat.js";
import { $, el, icon, patch, PRIVATE } from "./dom.js";
import { savePrompt } from "./library.js";
import { act, pills, toggle, togglePanel } from "./panel.js";
import { currentModel, defaultSystem, modelName, modelOf, set, signature, state } from "./state.js";
import { systemCount } from "./template.js";
import { placeIn } from "./tree.js";
import { preload } from "./write.js";

const DIALS = [
  { key: "temperature", name: "Temperature", tip: "At 0 the likeliest token always wins. At 1 the model speaks as it is", min: 0, max: 2, step: 0.05, off: null },
  { key: "top_p", name: "Top p", tip: "Only the likeliest tokens that together reach this probability", min: 0, max: 1, step: 0.01, off: 1 },
  { key: "top_k", name: "Top k", tip: "Only this many of the likeliest tokens", min: 0, max: 200, step: 1, off: 0 },
  { key: "min_p", name: "Min p", tip: "No token less likely than this share of the likeliest", min: 0, max: 0.5, step: 0.01, off: 0 },
  { key: "repetition_penalty", name: "Repetition", tip: "Above 1, tokens that already appeared become less likely", min: 0.8, max: 1.6, step: 0.01, off: 1 },
  { key: "max_tokens", name: "Length", tip: "The most tokens in a reply", min: 16, max: 2048, step: 16, off: null },
];
const gigabytes = (bytes) => (bytes / 1e9).toFixed(1);
let downloads = null;

// ---- The model ----

export function drawModels() {
  const model = currentModel();
  if (!model) return {};
  const families = Map.groupBy(state.models, (one) => one.family);
  return {
    body: [
      [...families].map(([family, stages]) => el("div", { class: `family${family === model.family ? " now" : ""}`, "data-id": family }, el("h3", {}, family),
        el("div", { class: "stages" }, stages.map((one) => el("button", { "aria-pressed": one.key === model.key, class: one.ready ? "" : "absent", "data-tip": one.ready ? one.repo : `${gigabytes(one.size)} GB to download`, onclick: () => choose(one.key) }, el("i"), one.stage))))),
      model.precisions.length > 1 ? toggle("4-bit", !state.exact, (isSmall) => { set({ exact: !isSmall }); preload(); }, "Faster, with slightly different numbers") : null,
    ],
  };
}

const isBase = (model) => /base/i.test(model?.stage ?? "");

export function choose(key) {
  const isSame = key === state.model;
  // A base model goes on from a text. It was never taught to answer one.
  set({ model: key, plain: isBase(state.models.find((model) => model.key === key)) });
  if (!isSame && currentModel().ready) preload();
}

// Take the model of a tree, with the format and the system prompt of that tree.
export function useModel({ model: signed, plain, system }) {
  const model = modelOf(signed);
  if (!model) return;
  const before = signature();
  set({ model: model.key, exact: Number(signed.split("@")[1]) === model.precisions[0], plain, ...(plain ? {} : { system: system === model.system ? null : system }) });
  if (signature() !== before && model.ready) preload();
}

// Ask the server how its models are, and keep asking while one is on its way.
export async function refresh() {
  const { models, judges } = await get("state");
  if (!models.some((model) => model.key === state.model)) state.model = models[0].key;
  // The page is newer than the server that still runs.
  if (!Array.isArray(judges)) return set({ models, problem: "The app has changed. Stop it in the terminal and start it again" });
  set({ models, judges });
  clearTimeout(downloads);
  if (models.some((model) => model.downloading)) downloads = setTimeout(refresh, 1000);
}

async function download(model, path) {
  await post(path, { model: model.key });
  await refresh();
}

// One line above the dock, only while there is something to know.
export function drawNotice() {
  const model = currentModel();
  const box = $("#notice");
  const parts = [];
  if (state.problem) parts.push(el("span", { class: "problem" }, state.problem), act("close", "Close", () => set({ problem: null })));
  else if (model && !model.ready && model.downloading) parts.push(el("span", {}, `${modelName(model.key)}, ${gigabytes(model.got)} of ${gigabytes(model.size)} GB`), el("progress", { max: String(model.size), value: String(model.got) }), el("button", { class: "quiet", onclick: () => download(model, "download/stop") }, "Pause"));
  else if (model && !model.ready) parts.push(el("span", {}, model.problem ? `The download stopped: ${model.problem}` : `${modelName(model.key)} is not on this Mac`), el("button", { class: "main", onclick: () => download(model, "download") }, icon("download"), `${gigabytes(model.size)} GB`));
  else if (state.run?.phase) parts.push(el("span", { class: "working" }, state.run.isLoadOnly || state.run.phase === "Loading" ? `Loading ${modelName(state.model)}` : state.run.phase));
  box.hidden = !parts.length;
  patch(box, parts);
}

// ---- The settings ----

export function drawTune() {
  const { settings } = state;
  const system = state.system ?? defaultSystem();
  const place = placeIn(state.chat, state.spot);
  const isOther = place && !staysIn(state.chat, place);
  const change = (key, value) => set({ settings: { ...state.settings, [key]: value } });
  const typed = (key, least, most) => (event) => {
    const value = Number(event.target.value);
    if (event.target.value !== "" && value >= least && value <= most) change(key, value);
  };
  return {
    body: [
      pills({ chat: "Chat", plain: "Plain text" }, state.plain ? "plain" : "chat", (key) => set({ plain: key === "plain" }), "Format"),
      isBase(currentModel()) && !state.plain ? note("Base models were not taught to chat.") : null,
      state.plain ? null : el("div", { class: "field" },
        el("div", { class: "label" }, el("h3", {}, "System prompt"), el("small", {}, `${systemCount()} tokens`),
          state.system === null ? null : el("button", { class: "quiet", onclick: () => { set({ system: null }); $("#system").value = defaultSystem(); } }, "Reset"),
          act("library", "Saved prompts", () => togglePanel("library", true)), act("save", "Save", () => system.trim() && savePrompt("system", system))),
        systemBox(system)),
      isOther ? note("The next replies start a tree of their own.") : null,
      el("div", { class: "dials" }, DIALS.map(({ key, name, tip, min, max, step, off }) => el("label", { class: `dial${settings[key] === off ? " off" : ""}`, "data-id": key, "data-tip": tip },
        el("span", {}, name),
        el("input", { type: "number", value: String(settings[key]), step: "any", "aria-label": name, oninput: typed(key, key === "max_tokens" ? 1 : key === "repetition_penalty" ? 0.1 : 0, key === "max_tokens" ? 65536 : key === "top_k" ? 100000 : key === "temperature" ? 5 : key === "repetition_penalty" ? 3 : 1) }),
        el("input", { type: "range", min: String(min), max: String(max), step: String(step), value: String(settings[key]), style: `--full:${(100 * (Math.min(max, settings[key]) - min)) / (max - min)}%`, "aria-label": name, oninput: (event) => change(key, Number(event.target.value)) }))),
      el("label", { class: "dial seed", "data-id": "seed", "data-tip": "Starts the draws from the same numbers. Growing twice with one seed repeats replies" }, el("span", {}, "Seed"),
        el("input", { type: "number", min: "0", step: "1", placeholder: "any", value: settings.seed === null ? "" : String(settings.seed), oninput: (event) => change("seed", event.target.value === "" ? null : Math.max(0, Math.round(Number(event.target.value)))) }))),
    ],
  };
}

const note = (text) => el("p", { class: "note" }, text);

function systemBox(text) {
  const area = el("textarea", { id: "system", rows: "5", ...PRIVATE, "aria-label": "System prompt", placeholder: "None", oninput: (event) => set({ system: event.target.value }) });
  area.value = text;
  return area;
}
