// The chat that is open: made, changed, saved, and opened again.

import { get, put, remove } from "./api.js";
import { changed, defaultSystem, newKey, set, state } from "./state.js";
import { atPrompt, path, withAllBelow } from "./tree.js";

const SAVE_AFTER_MS = 400;
const LONGEST_TITLE = 60;
let waiting = null;
let lastMade = 0;

export async function newChat() {
  await saveWaiting();
  state.readings = new Map();
  state.hidden = new Set();
  const chat = { id: newKey(), title: "", created: Date.now(), updated: Date.now(), messages: {}, questions: [], groups: [], pattern: "" };
  set({ chat, spot: null, reference: null });
}

export async function openChat(id) {
  await saveWaiting();
  const [chat, readings] = await Promise.all([get(`chats/${id}`), get(`chats/${id}/readings`)]);
  state.readings = new Map(Object.entries(readings));
  state.hidden = new Set();
  const lost = Object.values(chat.messages).filter((message) => message.role === "assistant" && !state.readings.has(message.key));
  for (const { key } of lost) for (const below of withAllBelow(chat, key)) delete chat.messages[below];
  set({ chat, spot: null, reference: null });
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
  // A tree keeps the format and the system prompt that its first prompt was read with.
  if (!added.parent) Object.assign(added, { plain: state.plain, system: state.plain ? null : (state.system ?? defaultSystem()) });
  chat.messages[added.key] = added;
  if (!chat.title && added.content.trim()) chat.title = added.content.trim().replace(/\s+/g, " ").slice(0, LONGEST_TITLE);
  save();
  return added;
}

export function formOf(chat, key) {
  const [root] = path(chat, key);
  return { plain: root.plain ?? chat.plain ?? false, system: root.system ?? chat.system ?? defaultSystem() };
}

// Whether the next replies would be read as those of a tree were.
export function hasSameForm(chat, key) {
  const { plain, system } = formOf(chat, key);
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
  // A reply that is still being written is saved once it ends.
  const messages = Object.fromEntries(Object.entries(chat.messages).filter(([, message]) => message.role === "user" || message.reason));
  if (!Object.keys(messages).length) return;
  chat.updated = Date.now();
  await put(`chats/${chat.id}`, { ...chat, messages });
  document.dispatchEvent(new Event("saved"));
}

export const saveReading = (key) => put(`chats/${state.chat.id}/${key}`, state.readings.get(key));

export const forgetChat = (id) => remove(`chats/${id}`);
