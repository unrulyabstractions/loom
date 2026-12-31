// The chat from top to bottom: the messages on the path to the one that is shown.

import { goTo, goToSpot, removeMessage, spotOf } from "./chat.js";
import { $, $$, el, fit, icon } from "./dom.js";
import { markdown } from "./markdown.js";
import { decimal, perplexity, totals } from "./numbers.js";
import { alphabetOf, changed, isBusy, modelName, state } from "./state.js";
import { toast } from "./toast.js";
import { spans } from "./tokens.js";
import { messagesUnder, path, tip } from "./tree.js";
import { grow, measure } from "./write.js";

let editing = null;
let drawn = ""; // what the page shows, to leave alone what did not change

export function drawRead() {
  const box = $("#read");
  if (state.view !== "read" || !state.chat) return;
  const messages = state.chat.at ? path(state.chat, state.chat.at) : [];
  const isAtEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  const looks = JSON.stringify([state.chat.id, state.colour, state.markers, state.unit, state.token, editing, isBusy(), [...state.picked]]);
  const list = $("#messages");
  if (looks !== drawn) list.replaceChildren();
  drawn = looks;
  const old = new Map($$(":scope > article", list).map((node) => [node.dataset.message, node]));
  const wanted = [];
  if (state.markers && state.colour !== "text" && state.readings.has("system") && !state.chat.plain) wanted.push(systemCard());
  for (const message of messages) {
    const reading = state.readings.get(message.key);
    const stamp = `${message.content.length}/${reading?.tokens.length}/${reading?.measured}/${message.reason}/${messagesUnder(state.chat, message.parent).length}/${message.speed}`;
    const held = old.get(message.key);
    wanted.push(held?.dataset.stamp === stamp ? held : card(message, reading, stamp));
  }
  list.replaceChildren(...wanted);
  if (isAtEnd && state.run?.keys.size) box.scrollTop = box.scrollHeight;
}

function systemCard() {
  return el("article", { class: "message system" }, el("header", {}, el("b", {}, "System prompt")), el("div", { class: "body tokens" }, spans(state.readings.get("system").tokens, "system").flat()));
}

function card(message, reading, stamp) {
  const isReply = message.role === "assistant";
  const isWriting = state.run?.keys.has(message.key);
  const beside = messagesUnder(state.chat, message.parent, message.role);
  const place = beside.indexOf(message);
  const node = el("article", { class: `message ${message.role}`, "data-message": message.key, "data-stamp": stamp });
  const go = (step) => () => goTo(tip(state.chat, beside[place + step].key));
  node.append(
    el("header", {},
      el("b", {}, isReply ? modelName(message.model) : state.chat.plain ? "Text" : "You"),
      beside.length > 1 ? el("span", { class: "pager" },
        el("button", { class: "icon", "aria-label": "The one before", disabled: place === 0, onclick: go(-1) }, icon("left")),
        `${place + 1} of ${beside.length}`,
        el("button", { class: "icon", "aria-label": "The next one", disabled: place === beside.length - 1, onclick: go(1) }, icon("right"))) : null,
      el("span", { class: "soft numbers" }, summary(reading)),
      el("span", { class: "acts" }, acts(message, isReply, isWriting))),
    editing === message.key ? editor(message) : body(message, reading, isWriting),
  );
  if (message.reason === "length" && !isWriting) node.append(el("p", { class: "hint" }, "It stopped at the token limit. ", el("button", { class: "link", onclick: () => grow(spotOf(state.chat, message.key), { replies: 1 }) }, "Go on from here")));
  if (isReply && message.reason === "stop" && !message.content.trim()) node.append(el("p", { class: "hint" }, "The model ended its reply at once."));
  return node;
}

function summary(reading) {
  const sum = reading && totals(reading);
  return sum ? `${sum.count} tokens, cross-entropy ${decimal(sum.crossEntropy, state.unit)}, perplexity ${perplexity(sum.perplexity)}` : "";
}

function body(message, reading, isWriting) {
  if (state.colour === "text" || !reading) {
    const shown = message.role === "assistant" && !state.chat.plain ? markdown(message.content) : message.content;
    return el("div", { class: `body ${message.role === "assistant" && !state.chat.plain ? "prose" : "plain"}${isWriting ? " writing" : ""}` }, shown);
  }
  const lead = message.role === "assistant" && state.markers ? spans(state.readings.get("lead")?.tokens ?? [], "lead") : [];
  const own = spans(reading.tokens, message.key).filter((_, index) => state.markers || !reading.tokens[index].marker);
  return el("div", { class: `body tokens ${state.colour}${isWriting ? " writing" : ""}` }, lead.flat(), own.flat());
}

function acts(message, isReply, isWriting) {
  if (isWriting) return [];
  const act = (name, label, onclick) => el("button", { class: "icon", title: label, "aria-label": label, onclick }, icon(name));
  const kind = isReply ? "reply" : "prompt";
  const id = `${state.chat.id}/${message.key}/${kind}`;
  return [
    el("button", { class: "pick", "aria-pressed": state.picked.has(id), title: `Pick this ${kind} for the map and for comparing`, onclick: () => pick(id) }, state.picked.has(id) ? "Picked" : "Pick"),
    act("copy", "Copy", () => navigator.clipboard.writeText(message.content).then(() => toast("Copied"))),
    isReply ? null : act("edit", "Edit as a new branch", () => edit(message.key)),
    isReply && !isBusy() ? act("again", "Another reply to the same prompt", () => grow({ prompt: message.parent, reply: null, depth: 0 }, { replies: 1 })) : null,
    isReply && !isBusy() ? act("more", "Go on from the end of this reply", () => grow(beforeEnd(message), { replies: 1 })) : null,
    !isBusy() && state.readings.get(message.key)?.measured.split("@")[0] !== state.model && alphabetOf(state.model) === alphabetOf(message.model ?? state.model) ? act("eye", "Take the numbers with the chosen model", () => measure(message.key)) : null,
    isBusy() ? null : act("trash", "Delete, with all below it", () => { const undo = removeMessage(message.key); toast("Deleted", undo); }),
  ];
}

// The end of a reply, before its end token, so that the model can go on.
function beforeEnd(message) {
  const { tokens } = state.readings.get(message.key);
  return { prompt: message.parent, reply: message.key, depth: tokens.length - (tokens.at(-1)?.marker ? 1 : 0) };
}

export function pick(id) {
  if (!state.picked.delete(id)) state.picked.add(id);
  changed();
}

function edit(key) {
  editing = key;
  drawRead();
  const area = $("#edit");
  fit(area);
  area.focus();
}

function editor(message) {
  const area = el("textarea", { id: "edit", rows: 2, oninput: () => fit(area) });
  area.value = message.content;
  const close = () => { editing = null; drawRead(); };
  const send = () => {
    editing = null;
    document.dispatchEvent(new CustomEvent("send", { detail: { parent: message.parent, content: area.value } }));
  };
  area.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) event.preventDefault(), send();
  });
  return el("div", { class: "body" }, area, el("div", { class: "bar" }, el("button", { onclick: close }, "Cancel"), el("button", { class: "main", onclick: send }, "Send as a new branch")));
}

// A click on a token shows its numbers, and moves the panel to that place in the tree.
export function watchRead() {
  $("#read").addEventListener("click", (event) => {
    const node = event.target.closest(".t");
    if (!node) return;
    const { key, index } = node.dataset;
    const message = state.chat.messages[key];
    if (message?.role === "assistant") goToSpot({ prompt: message.parent, reply: key, depth: Number(index) + 1 });
    else state.token = { message: key, index: Number(index) }, goTokens();
  });
}

const goTokens = () => document.dispatchEvent(new Event("token"));
