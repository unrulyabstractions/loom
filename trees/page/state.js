// What the page knows. Everything the person set last is remembered in this browser.

const KEPT = ["model", "exact", "settings", "plain", "system", "view", "colour", "markers", "unit", "shown", "tab", "wholeReplies", "judgedBy"];
const remembered = JSON.parse(localStorage.getItem("trees") ?? "{}");

export const state = {
  model: "olmo-3-7b/rl",
  exact: true,
  settings: { temperature: 1, top_p: 1, top_k: 0, min_p: 0, repetition_penalty: 1, max_tokens: 256, seed: null, replies: 8 },
  plain: false,
  system: null, // null stands for the default of the model
  view: "read",
  colour: "text",
  markers: false,
  unit: "nats",
  shown: "chance",
  tab: "here",
  wholeReplies: true,
  judgedBy: "claude", // or "mac"
  ...remembered,
  models: [],
  judges: {},
  chat: null,
  readings: new Map(), // how a model read each message of the chat, by the message's key
  spot: null, // the place in the tree that the panel speaks of
  reference: null, // another spot, to compare the default behavior with
  token: null, // { message, index }: the token that the panel shows
  hidden: new Set(), // models left out of the tree
  picked: new Set(), // texts for the map and for "picked replies": "chat/message/kind"
  run: null, // what is being written now
};

const listeners = new Set();
export const onChange = (listen) => listeners.add(listen);

// Tell every part of the page that something changed. They all draw once, in the next frame.
let asked = false;
export function changed() {
  if (asked) return;
  asked = true;
  requestAnimationFrame(() => {
    asked = false;
    for (const listen of listeners) listen();
  });
}

export function set(changes) {
  Object.assign(state, changes);
  localStorage.setItem("trees", JSON.stringify(Object.fromEntries(KEPT.map((key) => [key, state[key]]))));
  changed();
}

export const modelOf = (signed) => state.models.find((model) => model.key === signed.split("@")[0]);
export const currentModel = () => modelOf(state.model);
export const bits = (model = currentModel()) => (state.exact ? model.precisions[0] : model.precisions.at(-1));
export const defaultSystem = () => currentModel()?.system ?? "";
export const alphabetOf = (signed) => modelOf(signed)?.alphabet ?? signed;
export const keep = (message) => !state.hidden.has(message.model);

// Loading a model ahead of time does not count: anything else may cut in.
export const isBusy = () => Boolean(state.run && !state.run.isLoadOnly);

// A model as it is named beside a message: "olmo-3-7b/rl@16".
export const signature = () => `${state.model}@${bits()}`;

export function modelName(signed) {
  const model = modelOf(signed);
  if (!model) return signed;
  const isFast = Number(signed.split("@")[1]) < model.precisions[0];
  return `${model.family} ${model.stage}${isFast ? ", fast" : ""}`;
}

let counter = 0;
export const newKey = () => `${Date.now().toString(36)}-${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
