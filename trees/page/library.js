// The trees that were grown, and the prompts that were saved.

import { get, put, remove } from "./api.js";
import { forgetChat, newChat, openChat, save } from "./chat.js";
import { $, el } from "./dom.js";
import { questionsText, setQuestions } from "./axes.js";
import { act, note, togglePanel } from "./panel.js";
import { changed, isBusy, modelOf, newKey, set, state } from "./state.js";
import { toast } from "./toast.js";
import { write } from "./typing.js";

export const BUSY = "Stop the replies first";
let chats = [];
let prompts = [];
const leaving = new Set(); // deleted here, but still on disk until the way back closes

const KINDS = { system: "System prompt", prompt: "Prompt", questions: "Questions" };

export const savedChats = () => chats;
export const savedQuestions = () => prompts.filter((prompt) => prompt.kind === "questions" && !leaving.has(prompt.id));

export async function refreshLibrary() {
  [chats, prompts] = await Promise.all([get("chats"), get("prompts")]);
  changed();
}

export function drawLibrary() {
  const trees = chats.filter((chat) => !leaving.has(chat.id));
  const kept = prompts.filter((prompt) => !leaving.has(prompt.id));
  return {
    head: el("button", { class: "quiet", onclick: startNew }, "New tree"),
    body: [
      el("ul", { class: "list" }, trees.map((chat) => {
        const replies = chat.texts.filter((text) => text.role === "assistant");
        const models = [...new Set(replies.map((text) => modelOf(text.model)).filter(Boolean).map((model) => `${model.family.split(" ")[0]} ${model.stage}`))];
        return el("li", { "data-id": chat.id, class: chat.id === state.chat?.id ? "now" : "" },
          el("button", { onclick: () => open(chat.id) }, el("span", {}, chat.title || "Untitled"), el("small", {}, [`${replies.length} ${replies.length === 1 ? "reply" : "replies"}`, ...models].join(" · "))),
          act("edit", "Rename", () => rename(chat)), act("trash", "Delete", () => deleteChat(chat)));
      })),
      trees.length ? null : note("No trees yet."),
      kept.length ? el("h3", {}, "Saved") : null,
      el("ul", { class: "list prompts" }, kept.map((prompt) => el("li", { "data-id": prompt.id },
        el("button", { onclick: () => loadPrompt(prompt) }, el("span", {}, prompt.name), el("small", {}, KINDS[prompt.kind])),
        act("trash", "Delete", () => deletePrompt(prompt))))),
    ],
  };
}

export async function startNew() {
  if (isBusy()) return toast(BUSY);
  await newChat();
  write("");
}

async function open(id) {
  if (isBusy()) return toast(BUSY);
  await openChat(id);
}

async function rename(chat) {
  const name = await askName("Rename", chat.title, chat.texts[0]?.content ?? "");
  if (!name) return;
  if (chat.id === state.chat.id) (state.chat.title = name), save();
  else {
    await put(`chats/${chat.id}`, { ...(await get(`chats/${chat.id}`)), title: name });
    await refreshLibrary();
  }
}

function deleteChat(chat) {
  if (isBusy() && chat.id === state.chat.id) return toast(BUSY);
  leaving.add(chat.id);
  if (chat.id === state.chat.id) newChat();
  changed();
  toast("Deleted", () => { leaving.delete(chat.id); open(chat.id); }, () => forgetChat(chat.id).finally(() => leaving.delete(chat.id)).then(refreshLibrary));
}

function deletePrompt(prompt) {
  leaving.add(prompt.id);
  changed();
  toast("Deleted", () => { leaving.delete(prompt.id); changed(); }, () => remove(`prompts/${prompt.id}`).finally(() => leaving.delete(prompt.id)).then(refreshLibrary));
}

function loadPrompt(prompt) {
  if (prompt.kind === "system") {
    const before = state.system;
    set({ system: prompt.text });
    togglePanel("tune", true);
    toast(`Loaded “${prompt.name}”`, () => set({ system: before }));
  } else if (prompt.kind === "questions") {
    const before = questionsText();
    setQuestions(prompt.text);
    togglePanel("questions", true);
    toast(`Loaded “${prompt.name}”`, () => setQuestions(before));
  } else {
    set({ spot: null });
    write(prompt.text);
  }
}

// Save a prompt or a set of questions under a name. The same name and kind replace the one before.
export async function savePrompt(kind, text) {
  const name = await askName(`Save ${KINDS[kind].toLowerCase()}`, text.trim().split("\n")[0].slice(0, 40), text);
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
    $("form .main", dialog).value = "save";
  });
}
