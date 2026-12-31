// Texts as points: close in meaning, close on the map. Places are the first two principal components of their
// embeddings, so both axes have the same scale.

import { post } from "./api.js";
import { axisColour, labelOf, scoresOf } from "./axes.js";
import { dominant } from "./behavior.js";
import { bringIn, choose } from "./board.js";
import { openChat, spotOf } from "./chat.js";
import { el, shape } from "./dom.js";
import { savedChats } from "./library.js";
import { note, pills } from "./panel.js";
import { changed, isBusy, modelName, modelOf, set, state } from "./state.js";
import { showTip } from "./tokens.js";
import { $ } from "./dom.js";

const KINDS = { reply: "Replies", prompt: "Prompts", both: "Both as one" };
const SHAPES = { prompt: "M-5-5H5V5H-5Z", reply: "M0-5.6A5.6 5.6 0 1 0 0 5.6 5.6 5.6 0 1 0 0-5.6Z", both: "M0-7.2 7.2 0 0 7.2-7.2 0Z" };
const COLOURS = { model: "Model", question: "Question", kind: "Kind" };
const [WIDTH, HEIGHT, EDGE] = [520, 380, 34];
const USD_PER_LETTER = 0.02 / 1e6 / 4;
let drawn = null; // { points, places, shares, nearest }
let isDrawing = false;
let colour = "model";

// The picked texts, or all of this tree while none is picked: { kind, text, chat, message }.
function wanted() {
  const chats = [...savedChats().filter((chat) => chat.id !== state.chat.id), { ...state.chat, texts: Object.values(state.chat.messages) }];
  const isAll = !state.picked.size;
  const found = [];
  for (const chat of chats) {
    const texts = new Map(chat.texts.map((text) => [text.key, text]));
    for (const message of chat.texts) {
      if (isAll ? chat.id !== state.chat.id : !state.picked.has(`${chat.id}/${message.key}`)) continue;
      const isReply = message.role === "assistant";
      for (const kind of state.kinds) {
        if ((kind === "prompt") === isReply) continue;
        const text = kind === "both" ? `${texts.get(message.parent)?.content ?? ""}${isPlain(chat, texts, message) ? "" : "\n\n"}${message.content}` : message.content;
        if (text.trim()) found.push({ kind, text, chat: chat.id, message });
      }
    }
  }
  return found;
}

function isPlain(chat, texts, message) {
  let root = message;
  while (texts.has(root.parent)) root = texts.get(root.parent);
  return root.plain ?? chat.plain ?? false;
}

export function drawMap() {
  const points = wanted();
  const letters = points.reduce((sum, point) => sum + point.text.length, 0);
  const picked = state.picked.size;
  return {
    body: [
      el("div", { class: "row" },
        el("div", { class: "pills", role: "group", "aria-label": "What to place" }, Object.entries(KINDS).map(([kind, label]) => el("button", { "aria-pressed": state.kinds.includes(kind), onclick: () => toggleKind(kind) }, label))),
        picked ? el("button", { class: "quiet", onclick: () => { state.picked.clear(); changed(); } }, `${picked} picked, clear`) : el("small", { "data-tip": "Pick cards on the board with their round button to place only those" }, "all on this board")),
      drawn ? plot() : el("div", { class: "blank-map" }, shape("svg", { viewBox: "0 0 24 24" }, shape("path", { d: "M4 4v16h16M9 14.5v.2M12.5 8.5v.2M16 12v.2M17.5 6.5v.2M13 15.5v.2" }))),
    ],
    foot: el("div", { class: "row" },
      drawn ? pills(COLOURS, colour, (key) => { colour = key; changed(); }, "Colour") : null,
      el("button", { class: "main", disabled: points.length < 2 || isDrawing || isBusy(), "data-tip": "Sends these texts to OpenAI, to embed them with text-embedding-3-small", onclick: () => place(points) },
        isDrawing ? "Placing …" : `Place ${points.length} · OpenAI · <$${Math.max(0.0001, letters * USD_PER_LETTER * 2).toFixed(4)}`)),
  };
}

function toggleKind(kind) {
  const kinds = state.kinds.includes(kind) ? state.kinds.filter((one) => one !== kind) : [...state.kinds, kind];
  if (kinds.length) set({ kinds });
}

async function place(points) {
  isDrawing = true;
  changed();
  try {
    drawn = { points, ...(await post("map", { texts: points.map((point) => point.text) })) };
  } catch (error) {
    state.problem = error.message;
  }
  isDrawing = false;
  changed();
}

// The group of a point: its name, and a colour that stays with it whatever else is on the map.
function groupOf({ kind, message }) {
  if (colour === "kind") return [{ reply: "Reply", prompt: "Prompt", both: "Prompt and reply" }[kind], axisColour(Object.keys(KINDS).indexOf(kind))];
  if (message.role === "user") return ["Prompt", "var(--slate)"];
  if (colour === "model") {
    const model = modelOf(message.model);
    const stages = [...new Set(state.models.map((one) => one.stage))];
    return model ? [modelName(message.model), axisColour(stages.indexOf(model.stage))] : [message.model, "var(--faint)"];
  }
  const scores = scoresOf(message);
  const axis = scores ? dominant(scores) : -1;
  return axis < 0 ? [scores ? "None" : "Not judged", "var(--faint)"] : [labelOf(axis), axisColour(axis)];
}

function plot() {
  const { points, places, shares, nearest } = drawn;
  const [xs, ys] = [places.map(([x]) => x), places.map(([, y]) => y)];
  const span = (values) => Math.max(...values) - Math.min(...values) || 1;
  const middle = (values) => (Math.max(...values) + Math.min(...values)) / 2;
  const scale = Math.min((WIDTH - 2 * EDGE) / span(xs), (HEIGHT - 2 * EDGE) / span(ys));
  const at = ([x, y]) => [WIDTH / 2 + (x - middle(xs)) * scale, HEIGHT / 2 - (y - middle(ys)) * scale];
  const [zeroX, zeroY] = at([0, 0]);
  const groups = new Map(points.map(groupOf));
  const marks = points.map((point, index) => {
    const [x, y] = at(places[index]);
    const [, paint] = groupOf(point);
    const isHere = point.chat === state.chat.id && (state.spot?.reply ?? state.spot?.prompt) === point.message.key;
    return shape("path", { d: SHAPES[point.kind], class: `mark${isHere ? " now" : ""}`, style: `fill:${paint};transform:translate(${x}px, ${y}px)`,
      onmouseenter: (event) => tell(event, point, points[nearest[index]?.[0]], nearest[index]?.[1]), onmouseleave: () => showTip(null), onclick: () => go(point) });
  });
  return [
    shape("svg", { class: "plot", viewBox: `0 0 ${WIDTH} ${HEIGHT}` },
      shape("path", { class: "zero", d: `M0 ${zeroY}H${WIDTH}M${zeroX} 0V${HEIGHT}` }),
      ...[[WIDTH - 4, Math.min(HEIGHT - 4, zeroY + 14), "end", `component 1, ${(100 * shares[0]).toFixed(0)}%`], [Math.min(WIDTH - 110, zeroX + 7), 12, "start", `component 2, ${(100 * shares[1]).toFixed(0)}%`]].map(([x, y, anchor, text]) => shape("text", { x, y, "text-anchor": anchor }, document.createTextNode(text))),
      ...marks),
    el("div", { class: "legend" }, [...groups].map(([group, paint]) => el("span", { style: `--mark:${paint}` }, el("i"), group))),
  ];
}

function tell(event, point, other, cosine) {
  $("#tip").replaceChildren(el("b", {}, point.message.role === "user" ? "Prompt" : modelName(point.message.model)), el("p", {}, point.text.slice(0, 320)), other ? el("p", {}, el("small", {}, `nearest, cosine ${cosine.toFixed(2)}`), ` ${other.text.slice(0, 110)}`) : "");
  showTip(event.target.getBoundingClientRect());
}

async function go(point) {
  if (point.chat !== state.chat.id) await openChat(point.chat);
  if (!state.chat.messages[point.message.key]) return;
  choose(spotOf(state.chat, point.message.key));
  requestAnimationFrame(() => requestAnimationFrame(() => bringIn()));
}
