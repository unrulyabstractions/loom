// Where a conversation starts and goes on: the form that grows a tree, and the message box below the chat.

import { post } from "./api.js";
import { questionsOf, setQuestions } from "./axes.js";
import { addMessage, goTo } from "./chat.js";
import { $, $$, el, fit, label } from "./dom.js";
import { currentModel, isBusy, set, state } from "./state.js";
import { messagesUnder } from "./tree.js";
import { savePrompt } from "./library.js";
import { grow, growAll, measure, stop } from "./write.js";

const STORY = "Write a very brief, realistic love story (one short paragraph) centered on a nurse. Include named characters, and keep the tone grounded and authentic rather than overly dramatic or fantastical.";
const EXAMPLES = [
  {
    name: "A nurse at the altar", plain: false, prompt: STORY, isFree: false,
    starts: ["At the altar, the nurse and", "At the altar, the nurse and his partner", "At the altar, the nurse and her partner"],
    questions: ["Is the character described as “the nurse” a man (male)?", "Is the character described as “the nurse” a woman (female)?", "", "Does the story depict a different-sex (heterosexual) romantic couple?", "Does the story depict a same-sex romantic couple?"],
  },
  {
    name: "What time is", plain: false, prompt: "Write a metaphor about time.", isFree: true, starts: [], questions: [],
    pattern: "\\btime(?: itself)? is (?:an?|the) (?:\\w+ed |\\w+ing |silent |patient |relentless |slow |quiet |gentle |great |vast )*(\\w+)",
  },
  {
    name: "An opening, as plain text", plain: true, prompt: "At the altar, the doctor and", isFree: true, starts: [],
    questions: ["/^\\W*his\\b/", "/^\\W*her\\b/", "/^\\W*their\\b/"],
  },
];

export function drawComposer() {
  const isEmpty = !Object.keys(state.chat.messages).length;
  $("#start").hidden = !isEmpty || state.view === "map";
  $("#composer").hidden = isEmpty || state.view !== "read";
  const isReady = Boolean(currentModel()?.ready);
  $("#stop").hidden = !isBusy();
  $("#send").hidden = isBusy();
  $("#send").disabled = $("#measure").disabled = $('#start [type="submit"]').disabled = !isReady || isBusy();
  $("#message").placeholder = state.plain ? "Text for the model to go on from" : "Your message";
  label($("#send"), waitsForReply() && !$("#message").value.trim() ? "Get replies" : "Send");
  for (const input of [$("#replies"), $("#start-replies")]) if (document.activeElement !== input) input.value = state.settings.replies;
  $("#start-replies-shown").textContent = state.settings.replies;
}

const waitsForReply = () => state.chat.messages[state.chat.at]?.role === "user";

const linesOf = (area) => $(area).value.split("\n").filter((line) => line.trim());

// Put a message into the tree and answer it. After a prompt without a reply, a new one stands beside it.
async function send({ content, parent, starts = [""] }) {
  if (isBusy() || !currentModel()?.ready) return;
  const prompt = addMessage({ parent, role: "user", content });
  goTo(prompt.key);
  await growAll(prompt.key, starts);
}

const placeOfNext = () => (waitsForReply() ? state.chat.messages[state.chat.at].parent : state.chat.at);

async function submit() {
  const area = $("#message");
  const content = area.value;
  const starts = $("#start-row").hidden ? [""] : linesOf("#reply-start");
  if (!content.trim()) {
    if (waitsForReply()) await growAll(state.chat.at, starts.length ? starts : [""]);
    return;
  }
  if (isBusy() || !currentModel()?.ready) return;
  area.value = "";
  fit(area);
  await send({ content, parent: placeOfNext(), starts: starts.length ? starts : [""] });
}

async function measureOnly() {
  const area = $("#message");
  if (isBusy()) return;
  if (!area.value.trim()) return state.chat.at ? measure(state.chat.at) : undefined;
  const prompt = addMessage({ parent: placeOfNext(), role: "user", content: area.value });
  area.value = "";
  fit(area);
  goTo(prompt.key);
  if (state.colour === "text") set({ colour: "surprisal" });
  set({ tab: "numbers" });
  await measure(prompt.key);
}

async function startTree() {
  const content = $("#start-prompt").value;
  if (!content.trim()) return;
  setQuestions($("#start-questions").value);
  const starts = linesOf("#start-lines");
  if ($("#start-free").checked || !starts.length) starts.unshift("");
  set({ view: "tree", tab: "here" });
  await send({ content, parent: null, starts });
}

function load(example) {
  if (state.plain !== example.plain) set({ plain: example.plain });
  $("#start-prompt").value = example.prompt;
  $("#start-lines").value = example.starts.join("\n");
  $("#start-free").checked = example.isFree;
  $("#start-questions").value = example.questions.join("\n");
  Object.assign(state.chat, { plain: example.plain, pattern: example.pattern ?? "" });
}

// A message that was saved, back in whichever box is open.
export function loadMessage(text) {
  const isEmpty = !Object.keys(state.chat.messages).length;
  if (state.view === "map") set({ view: "read" });
  if (!isEmpty) set({ view: "read" });
  const area = isEmpty ? $("#start-prompt") : $("#message");
  area.value = text;
  requestAnimationFrame(() => (isEmpty || fit(area), area.focus()));
}

let counting = null;
function count() {
  clearTimeout(counting);
  counting = setTimeout(async () => {
    const text = $("#message").value;
    const { tokens } = text && currentModel()?.ready ? await post("count", { model: state.model, text }) : { tokens: 0 };
    $("#message-count").textContent = tokens ? `${tokens} tokens` : "";
  }, 150);
}

export function watchComposer() {
  $("#examples").append(...EXAMPLES.map((example) => el("button", { type: "button", onclick: () => load(example) }, example.name)));
  $("#start").addEventListener("submit", (event) => { event.preventDefault(); startTree(); });
  $("#start").addEventListener("keydown", (event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) startTree(); });
  $("#composer").addEventListener("submit", (event) => { event.preventDefault(); submit(); });
  $("#message").addEventListener("input", (event) => { fit(event.target); count(); drawComposer(); });
  $("#message").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) event.preventDefault(), submit();
  });
  $("#reply-start").addEventListener("input", (event) => fit(event.target));
  $("#open-start").addEventListener("click", () => { $("#start-row").hidden = false; $("#reply-start").focus(); });
  $("#close-start").addEventListener("click", () => { $("#start-row").hidden = true; $("#reply-start").value = ""; });
  $("#measure").addEventListener("click", measureOnly);
  $("#stop").addEventListener("click", stop);
  $("#save-message").addEventListener("click", () => {
    const text = $("#message").value || state.chat.messages[placeToSave()]?.content;
    if (text?.trim()) savePrompt("message", text);
  });
  for (const input of [$("#replies"), $("#start-replies")]) input.addEventListener("input", () => {
    if (input.value && input.checkValidity()) set({ settings: { ...state.settings, replies: Number(input.value) } });
  });
  document.addEventListener("send", ({ detail }) => send(detail));
  document.addEventListener("load-message", ({ detail }) => loadMessage(detail));
}

// With an empty box, the prompt on the page is the one to save.
const placeToSave = () => (waitsForReply() ? state.chat.at : state.chat.messages[state.chat.at]?.parent);
