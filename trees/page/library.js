// The side of the page: the trees that were grown, and the prompts that were saved.

import { get, put, remove } from "./api.js";
import { forgetChat, newChat, openChat, save } from "./chat.js";
import { $, el, icon } from "./dom.js";
import { isBusy, modelOf, newKey, set, state } from "./state.js";
import { toast } from "./toast.js";

export const BUSY = "Wait until the replies are written, or stop them first";
let chats = [];
let prompts = [];
let leaving = new Set(); // deleted here, but still on disk until the way back closes

export async function refreshLibrary() {
  [chats, prompts] = await Promise.all([get("chats"), get("prompts")]);
  drawLibrary();
}

const small = (name, label, onclick) => el("button", { class: "icon", title: label, "aria-label": label, onclick: (event) => { event.stopPropagation(); onclick(); } }, icon(name));

export function drawLibrary() {
  const listed = chats.filter((chat) => !leaving.has(chat.id));
  $("#chats").replaceChildren(...listed.map((chat) => {
    const replies = chat.texts.filter((text) => text.role === "assistant").length;
    const stages = [...new Set(chat.texts.map((text) => text.model && modelOf(text.model)?.stage).filter(Boolean))];
    return el("li", { class: chat.id === state.chat?.id ? "now" : "" }, el("button", { onclick: () => open(chat.id) }, el("span", {}, chat.title || "Untitled"), el("small", {}, `${replies} ${replies === 1 ? "reply" : "replies"}${stages.length ? `, ${stages.join(", ")}` : ""}`)),
      small("edit", "Rename", () => rename(chat)), small("trash", "Delete", () => deleteChat(chat)));
  }));
  $("#no-chats").hidden = listed.length > 0;
  const kept = prompts.filter((prompt) => !leaving.has(prompt.id));
  $("#prompts").replaceChildren(...kept.map((prompt) => el("li", {}, el("button", { title: prompt.text.slice(0, 300), onclick: () => loadPrompt(prompt) }, el("span", {}, prompt.name), el("small", {}, prompt.kind === "system" ? "System prompt" : "Message")),
    small("trash", "Delete", () => deletePrompt(prompt)))));
  $("#no-prompts").hidden = kept.length > 0;
}

async function open(id) {
  document.body.classList.remove("side-open");
  if (isBusy()) return toast(BUSY);
  await openChat(id);
  drawLibrary();
}

async function rename(chat) {
  const name = await askName("Rename this tree", chat.title, chat.texts[0]?.content ?? "");
  if (!name) return;
  if (chat.id === state.chat.id) state.chat.title = name, save();
  else {
    const whole = await get(`chats/${chat.id}`);
    await put(`chats/${chat.id}`, { ...whole, title: name });
    await refreshLibrary();
  }
}

function deleteChat(chat) {
  if (isBusy() && chat.id === state.chat.id) return toast(BUSY);
  leaving.add(chat.id);
  if (chat.id === state.chat.id) newChat();
  drawLibrary();
  toast(`Deleted “${chat.title || "Untitled"}”`, () => { leaving.delete(chat.id); open(chat.id); }, () => forgetChat(chat.id).finally(() => leaving.delete(chat.id)).then(refreshLibrary));
}

function deletePrompt(prompt) {
  leaving.add(prompt.id);
  drawLibrary();
  toast(`Deleted “${prompt.name}”`, () => { leaving.delete(prompt.id); drawLibrary(); }, () => remove(`prompts/${prompt.id}`).finally(() => leaving.delete(prompt.id)).then(refreshLibrary));
}

function loadPrompt(prompt) {
  document.body.classList.remove("side-open");
  if (prompt.kind === "system") {
    const before = state.system;
    set({ system: prompt.text, tab: "settings", plain: state.plain });
    toast(`Loaded “${prompt.name}”`, () => set({ system: before }));
  } else document.dispatchEvent(new CustomEvent("load-message", { detail: prompt.text }));
}

// Save a prompt under a name. The same name and kind replace the one before.
export async function savePrompt(kind, text) {
  const name = await askName(kind === "system" ? "Save this system prompt" : "Save this message", text.trim().split("\n")[0].slice(0, 40), text);
  if (!name) return;
  const same = prompts.find((prompt) => prompt.kind === kind && prompt.name === name);
  await put(`prompts/${same?.id ?? newKey()}`, { name, kind, text, updated: Date.now() });
  await refreshLibrary();
  toast(same ? `Replaced “${name}”` : `Saved “${name}”`, same ? async () => { await put(`prompts/${same.id}`, same); refreshLibrary(); } : null);
}

function askName(title, suggestion, preview) {
  const dialog = $("#save-dialog");
  $("#save-title").textContent = title;
  $("#save-name").value = suggestion;
  $("#save-preview").textContent = preview.slice(0, 300);
  dialog.returnValue = "";
  dialog.showModal();
  $("#save-name").select();
  return new Promise((resolve) => {
    dialog.onclose = () => resolve(dialog.returnValue === "save" ? $("#save-name").value.trim() : null);
    $("#save-cancel").onclick = () => dialog.close("");
    $("form", dialog).onsubmit = () => (dialog.returnValue = "save");
    $("form .main", dialog).value = "save";
  });
}
