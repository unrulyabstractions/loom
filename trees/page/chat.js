// The chat that is open: made, changed, saved, and opened again.

import { get, put, remove } from "./api.js";
import { changed, newKey, set, state } from "./state.js";
import { atPrompt, messagesUnder, tip, withAllBelow } from "./tree.js";

const SAVE_AFTER_MS = 400;
const LONGEST_TITLE = 60;
let waiting = null;
let lastMade = 0;

export function newChat() {
  state.readings = new Map();
  state.hidden = new Set();
  const chat = { id: newKey(), title: "", created: Date.now(), updated: Date.now(), plain: state.plain, system: state.system, messages: {}, at: null, questions: [], groups: [], pattern: "" };
  set({ chat, spot: null, reference: null, token: null });
}

export async function openChat(id) {
  const [chat, readings] = await Promise.all([get(`chats/${id}`), get(`chats/${id}/readings`)]);
  state.readings = new Map(Object.entries(readings));
  state.hidden = new Set();
  if (!chat.messages[chat.at]) chat.at = Object.keys(chat.messages)[0] ?? null;
  if (chat.at) chat.at = tip(chat, chat.at);
  set({ chat, plain: chat.plain, system: chat.system, spot: chat.at ? spotOf(chat, chat.at) : null, reference: null, token: null });
}

export function spotOf(chat, key) {
  const message = chat.messages[key];
  if (message.role === "user") return atPrompt(key);
  return { prompt: message.parent, reply: key, depth: state.readings.get(key)?.tokens.length ?? 0 };
}

export function addMessage(message) {
  const { chat } = state;
  lastMade = Math.max(Date.now(), lastMade + 1);
  const added = { key: newKey(), made: lastMade, ...message };
  chat.messages[added.key] = added;
  if (!chat.title && added.content.trim()) chat.title = added.content.trim().replace(/\s+/g, " ").slice(0, LONGEST_TITLE);
  save();
  return added;
}

export function removeMessage(key) {
  const { chat } = state;
  const { parent } = chat.messages[key];
  const gone = withAllBelow(chat, key).map((below) => [chat.messages[below], state.readings.get(below)]);
  for (const [message] of gone) {
    delete chat.messages[message.key];
    state.readings.delete(message.key);
  }
  const [beside] = messagesUnder(chat, parent);
  goTo(beside ? tip(chat, beside.key) : parent);
  save();
  return () => {
    for (const [message, reading] of gone) {
      chat.messages[message.key] = message;
      if (reading) state.readings.set(message.key, reading);
    }
    goTo(tip(chat, key));
    save();
  };
}

// Show a message: the chat ends with it, and the panel speaks of its place in the tree.
export function goTo(key) {
  state.chat.at = key;
  set({ spot: key ? spotOf(state.chat, key) : null, token: null });
}

export function goToSpot(spot) {
  const { chat } = state;
  chat.at = spot.reply ?? tip(chat, spot.prompt);
  set({ spot, token: spot.reply && spot.depth ? { message: spot.reply, index: spot.depth - 1 } : null });
}

export function save() {
  clearTimeout(waiting);
  waiting = setTimeout(saveNow, SAVE_AFTER_MS);
  changed();
}

export async function saveNow() {
  clearTimeout(waiting);
  const { chat } = state;
  if (!Object.keys(chat.messages).length) return;
  chat.updated = Date.now();
  Object.assign(chat, { plain: state.plain, system: state.system });
  await put(`chats/${chat.id}`, chat);
  document.dispatchEvent(new Event("saved"));
}

export const saveReading = (key) => put(`chats/${state.chat.id}/${key}`, state.readings.get(key));

export const forgetChat = (id) => remove(`chats/${id}`);
