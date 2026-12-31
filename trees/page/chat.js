// The chat that is open: made, changed, saved, and opened again.

import { get, put, remove } from "./api.js";
import { changed, defaultSystem, modelOf, newKey, set, signature, state } from "./state.js";
import { atPrompt, partByModel, path, textOf, withAllBelow } from "./tree.js";

const SAVE_AFTER_MS = 400;
const LONGEST_TITLE = 60;
let waiting = null;
let lastMade = 0;
let saving = Promise.resolve(); // what is saved goes out in order, so that nothing older comes last
const unfinished = new Map(); // replies that are being written, as they were last saved

export async function newChat() {
  await saveWaiting();
  state.readings = new Map();
  const { questions = [], groups = [] } = state.chat ?? JSON.parse(localStorage.getItem("questions") ?? "{}"); // the next tree is asked the same
  const chat = { id: newKey(), title: "", created: Date.now(), updated: Date.now(), messages: {}, questions, groups, pattern: "" };
  sessionStorage.removeItem("chat");
  set({ chat, spot: null, reference: null });
}

// The chat that this tab had open before it was loaded again.
export async function reopenChat() {
  const id = sessionStorage.getItem("chat");
  await (id ? openChat(id).catch(newChat) : newChat());
}

export async function openChat(id) {
  await saveWaiting();
  const [chat, readings] = await Promise.all([get(`chats/${id}`), get(`chats/${id}/readings`)]);
  state.readings = new Map(Object.entries(readings));
  const lost = Object.values(chat.messages).filter((message) => message.role === "assistant" && !state.readings.has(message.key));
  for (const { key } of lost) for (const below of withAllBelow(chat, key)) delete chat.messages[below];
  // The page may have closed between saving the tokens of a reply and saving its text.
  for (const message of Object.values(chat.messages)) if (message.reason === "stopped") message.content = textOf(state.readings.get(message.key).tokens);
  sessionStorage.setItem("chat", id);
  const isParted = partByModel(chat, state.readings, newKey);
  set({ chat, spot: null, reference: null });
  if (!isParted) return;
  for (const key of state.readings.keys()) if (!(key in readings)) saveReading(key);
  save();
}

// The place right after a message.
export function spotOf(chat, key) {
  const message = chat.messages[key];
  if (message.role === "user") return atPrompt(key);
  return { prompt: message.parent, reply: key, depth: state.readings.get(key)?.tokens.length ?? 0 };
}

export function addMessage(message) {
  const { chat } = state;
  lastMade = Math.max(Date.now(), lastMade + 1);
  const added = { key: newKey(), made: lastMade, ...message };
  // A tree belongs to one model, in one format and under one system prompt.
  if (!added.parent) Object.assign(added, { model: signature(), plain: state.plain, system: state.plain ? null : (state.system ?? defaultSystem()) });
  chat.messages[added.key] = added;
  sessionStorage.setItem("chat", chat.id);
  if (!chat.title && added.content.trim()) chat.title = added.content.trim().replace(/\s+/g, " ").slice(0, LONGEST_TITLE);
  save();
  return added;
}

export function formOf(chat, key) {
  const [root] = path(chat, key);
  const model = root.model ?? signature();
  return { model, plain: root.plain ?? chat.plain ?? false, system: root.system ?? chat.system ?? modelOf(model)?.system ?? "" };
}

// Whether the next replies at a spot belong to its tree. Another model never does. Another format or system prompt
// starts anew at the first prompt, and further down the tree keeps its own.
export function staysIn(chat, spot) {
  const { model, plain, system } = formOf(chat, spot.prompt);
  if (model !== signature()) return false;
  if (spot.depth || chat.messages[spot.prompt].parent) return true;
  return plain === state.plain && (plain || system === (state.system ?? defaultSystem()));
}

export function removeMessage(key) {
  const { chat } = state;
  const { parent } = chat.messages[key];
  const gone = withAllBelow(chat, key).map((below) => [chat.messages[below], state.readings.get(below)]);
  for (const [message] of gone) {
    delete chat.messages[message.key];
    state.readings.delete(message.key);
  }
  set({ spot: parent ? spotOf(chat, parent) : null, reference: null });
  save();
  return () => {
    for (const [message, reading] of gone) {
      chat.messages[message.key] = message;
      if (reading) state.readings.set(message.key, reading);
    }
    set({ spot: spotOf(chat, key) });
    save();
  };
}

export function save() {
  clearTimeout(waiting);
  waiting = setTimeout(saveWaiting, SAVE_AFTER_MS);
  changed();
}

// Write down what the last changes left, now.
export async function saveWaiting() {
  if (waiting === null) return;
  clearTimeout(waiting);
  waiting = null;
  await saveNow(state.chat);
}

export async function saveNow(chat) {
  const known = Object.values(chat.messages).map((message) => (message.role === "user" || message.reason ? message : unfinished.get(message.key)));
  const messages = Object.fromEntries(known.filter(Boolean).map((message) => [message.key, message]));
  if (!Object.keys(messages).length) return;
  chat.updated = Date.now();
  await inOrder(() => put(`chats/${chat.id}`, { ...chat, messages }));
  document.dispatchEvent(new Event("saved"));
}

export function saveReading(key) {
  const [id, reading] = [state.chat.id, state.readings.get(key)];
  return inOrder(() => put(`chats/${id}/${key}`, reading));
}

// Save replies as far as they are written. If the page closes now, they count as stopped here.
export async function saveUnfinished(keys) {
  const { chat } = state;
  const written = keys.map((key) => ({ ...chat.messages[key], reason: "stopped" }));
  await Promise.all(keys.map(saveReading));
  for (const message of written) unfinished.set(message.key, message);
  await saveNow(chat);
}

function inOrder(act) {
  const done = saving.then(act);
  saving = done.catch(() => {});
  return done;
}

export const forgetChat = (id) => remove(`chats/${id}`);
