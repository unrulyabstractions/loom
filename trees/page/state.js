// What the page knows. What the person set last is remembered in this browser.

const KEPT = ["model", "exact", "settings", "plain", "system", "colour", "special", "unit", "wholeReplies", "judgedBy", "kinds"];
const remembered = JSON.parse(localStorage.getItem("board") ?? "{}");

export const state = {
  model: "olmo-3-7b/rl",
  exact: true,
  settings: { temperature: 1, top_p: 1, top_k: 0, min_p: 0, repetition_penalty: 1, max_tokens: 256, seed: null, replies: 8 },
  plain: false,
  system: null, // null stands for the default of the model
  colour: "text", // or "tokens", "surprisal", "entropy"
  special: true, // whether the special tokens are shown, as the model reads and writes them
  unit: "nats",
  wholeReplies: true,
  judgedBy: "claude", // or "mac"
  kinds: ["reply"], // what the map embeds: "reply", "prompt", "both"
  ...remembered,
  models: [],
  judges: {},
  chat: null,
  readings: new Map(), // how a model read each message of the chat, by the message's key
  spot: null, // the chosen place in the tree
  reference: null, // the place that orientations are taken from
  shown: null, // the measure that stands at every branching point
  hidden: new Set(), // models left out of the tree
  picked: new Set(), // messages for the map and for comparing: "chat/message"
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
  localStorage.setItem("board", JSON.stringify(Object.fromEntries(KEPT.map((key) => [key, state[key]]))));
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
export const isEmpty = () => !Object.keys(state.chat?.messages ?? {}).length;

// A model as it is named beside a message: "olmo-3-7b/rl@16".
export const signature = () => `${state.model}@${bits()}`;

export function modelName(signed) {
  const model = modelOf(signed);
  if (!model) return signed;
  const isSmall = Number(signed.split("@")[1]) < model.precisions[0];
  return `${model.family} ${model.stage}${isSmall ? ", 4-bit" : ""}`;
}

export const pickId = (key) => `${state.chat.id}/${key}`;
export const pickedReplies = () => Object.values(state.chat?.messages ?? {}).filter((message) => message.role === "assistant" && state.picked.has(pickId(message.key)));

let counter = 0;
export const newKey = () => `${Date.now().toString(36)}-${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
