// Chosen texts as points: close in meaning, close on the map. Places are the first two principal components of
// their embeddings, so both axes have the same scale.

import { get, post } from "./api.js";
import { openChat, spotOf } from "./chat.js";
import { $, $$, el } from "./dom.js";
import { modelName, modelOf, set, state } from "./state.js";

const KINDS = { prompt: "Prompt", reply: "Reply", both: "Prompt and reply" };
const SHAPES = { prompt: "M-5-5H5V5H-5Z", reply: "M0-5.6A5.6 5.6 0 1 0 0 5.6 5.6 5.6 0 1 0 0-5.6Z", both: "M0-7.2 7.2 0 0 7.2-7.2 0Z" };
const COLOURS = { kind: "kind", family: "model family", stage: "training stage" };
const SVG = "http://www.w3.org/2000/svg";
let chats = [];
let drawn = null; // { points, places, shares, nearest }
let drawing = false;
let colour = "kind";

export async function openMap() {
  chats = await get("chats");
  drawMap();
}

const idOf = (chat, text, kind) => `${chat.id}/${text.key}/${kind}`;

// Every picked text that still exists, as { id, kind, text, model, chat, message }.
function pickedTexts() {
  const found = [];
  for (const chat of chats) {
    const texts = new Map(chat.texts.map((text) => [text.key, text]));
    for (const text of chat.texts) {
      for (const kind of Object.keys(KINDS)) {
        if (!state.picked.has(idOf(chat, text, kind))) continue;
        const prompt = text.role === "assistant" ? texts.get(text.parent) : null;
        const content = kind === "both" ? `${prompt?.content ?? ""}${chat.plain ? "" : "\n\n"}${text.content}` : text.content;
        if (content.trim()) found.push({ id: idOf(chat, text, kind), kind, text: content, model: text.model, chat, message: text });
      }
    }
  }
  return found;
}

export function drawMap() {
  if (state.view !== "map") return;
  const isEmpty = !chats.some((chat) => chat.texts.length);
  $("#texts").replaceChildren(...(isEmpty ? [el("p", { class: "hint" }, "Grow a tree first. Its prompts and replies are then listed here.")] : chats.map(chatBox)));
  const count = pickedTexts().length;
  const draw = $("#draw");
  draw.disabled = count < 2 || drawing;
  draw.textContent = drawing ? "Embedding …" : count < 2 ? "Pick at least two texts" : `Draw ${count} texts`;
  const select = $("#map-colour");
  if (!select.options.length) select.append(...Object.entries(COLOURS).map(([key, name]) => el("option", { value: key }, name)));
  select.value = colour;
  drawPlot();
}

function chatBox(chat) {
  const texts = new Map(chat.texts.map((text) => [text.key, text]));
  const box = (text, kind) => el("label", { title: KINDS[kind] }, el("input", { type: "checkbox", checked: state.picked.has(idOf(chat, text, kind)), onchange: (event) => { toggle(idOf(chat, text, kind), event.target.checked); drawMap(); } }), { prompt: "P", reply: "R", both: "P+R" }[kind]);
  return el("details", { open: chat.id === state.chat?.id || chat.texts.some((text) => Object.keys(KINDS).some((kind) => state.picked.has(idOf(chat, text, kind)))) }, el("summary", {}, chat.title || "Untitled", el("small", {}, ` ${chat.texts.length} texts`)),
    [...texts.values()].filter((text) => text.content.trim()).map((text) => el("div", { class: "text" }, el("p", {}, el("b", {}, text.role === "user" ? "Prompt" : modelName(text.model)), ` ${text.content.slice(0, 140)}`), el("span", {}, text.role === "user" ? box(text, "prompt") : [box(text, "reply"), box(text, "both")]))));
}

const toggle = (id, isOn) => (isOn ? state.picked.add(id) : state.picked.delete(id));

function pickAll(kind) {
  const mine = chats.filter((chat) => chat.id === state.chat?.id && chat.texts.length);
  const from = mine.length ? mine : chats;
  state.picked.clear();
  if (kind !== "none") for (const chat of from) for (const text of chat.texts) if ((text.role === "user") === (kind === "prompt") && text.content.trim()) state.picked.add(idOf(chat, text, kind));
  drawMap();
}

async function draw() {
  const points = pickedTexts();
  drawing = true;
  drawMap();
  try {
    drawn = { points, ...(await post("map", { texts: points.map((point) => point.text) })) };
    set({ problem: null });
  } catch (error) {
    set({ problem: error.message });
  }
  drawing = false;
  drawMap();
}

// Every group there could be, so that a colour stays with its group whatever is on the map.
const allGroups = () => (colour === "kind" ? Object.values(KINDS) : [...new Set(state.models.map((model) => model[colour])), "Prompt"]);

const groupOf = (point) => (colour === "kind" ? KINDS[point.kind] : point.model ? modelOf(point.model)?.[colour] : "Prompt");

function drawPlot() {
  const plot = $("#plot");
  if (!drawn) return plot.replaceChildren(el("p", { class: "hint" }, "Pick texts on the left, then draw them. Texts with similar meaning land close together."));
  const { points, places, shares, nearest } = drawn;
  const [width, height] = [plot.clientWidth, plot.clientHeight];
  const [xs, ys] = [places.map(([x]) => x), places.map(([, y]) => y)];
  const span = (values) => Math.max(...values) - Math.min(...values) || 1;
  const middle = (values) => (Math.max(...values) + Math.min(...values)) / 2;
  const scale = Math.min((width - 90) / span(xs), (height - 90) / span(ys));
  const at = ([x, y]) => [width / 2 + (x - middle(xs)) * scale, height / 2 - (y - middle(ys)) * scale];
  const present = new Set(points.map(groupOf));
  const order = allGroups();
  const groups = order.filter((group) => present.has(group));
  const paint = (group) => `var(--group-${(order.indexOf(group) % 6) + 1})`;
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const part = (tag, attributes, text) => { const node = document.createElementNS(SVG, tag); for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value); if (text) node.textContent = text; svg.append(node); return node; };
  const [zeroX, zeroY] = at([0, 0]);
  part("path", { class: "zero", d: `M0 ${zeroY}H${width}M${zeroX} 0V${height}` });
  part("text", { x: width - 8, y: zeroY - 6, "text-anchor": "end" }, `Component 1, ${(100 * shares[0]).toFixed(0)}% of the variance`);
  part("text", { x: zeroX + 8, y: 14 }, `Component 2, ${(100 * shares[1]).toFixed(0)}%`);
  points.forEach((point, index) => {
    const [x, y] = at(places[index]);
    const mark = part("path", { d: SHAPES[point.kind], transform: `translate(${x} ${y})`, class: "mark", tabindex: 0, style: `fill:${paint(groupOf(point))}`, "aria-label": point.text.slice(0, 80) });
    const show = () => showPoint(point, nearest[index] && points[nearest[index][0]], nearest[index]?.[1]);
    mark.addEventListener("mouseenter", show);
    mark.addEventListener("focus", show);
    mark.addEventListener("click", async () => {
      if (point.chat.id !== state.chat.id) await openChat(point.chat.id);
      state.chat.at = point.message.key;
      set({ view: "read", spot: spotOf(state.chat, point.message.key) });
    });
  });
  plot.replaceChildren(svg);
  const shapes = [...new Set(points.map((point) => point.kind))];
  const sign = (kind, fill) => { const node = document.createElementNS(SVG, "svg"); node.setAttribute("viewBox", "-8 -8 16 16"); const shape = document.createElementNS(SVG, "path"); shape.setAttribute("d", SHAPES[kind]); shape.setAttribute("style", `fill:${fill}`); node.append(shape); return node; };
  $("#map-legend").replaceChildren(...(colour === "kind" ? shapes.map((kind) => el("span", {}, sign(kind, paint(KINDS[kind])), KINDS[kind]))
    : [...groups.map((group) => el("span", {}, sign("reply", paint(group)), group)), ...(shapes.length > 1 ? shapes : []).map((kind) => el("span", {}, sign(kind, "var(--soft)"), KINDS[kind]))]));
}

function showPoint(point, other, cosine) {
  $("#mark").replaceChildren(el("p", {}, el("b", {}, `${KINDS[point.kind]}${point.model ? `, ${modelName(point.model)}` : ""} `), point.text.slice(0, 420)),
    other ? el("p", { class: "soft" }, `Nearest, at cosine ${cosine.toFixed(2)}: ${other.text.slice(0, 160)}`) : "");
}

export function watchMap() {
  $("#draw").addEventListener("click", draw);
  $("#map-colour").addEventListener("change", (event) => { colour = event.target.value; drawPlot(); });
  for (const button of $$("[data-all]")) button.addEventListener("click", () => pickAll(button.dataset.all));
  new ResizeObserver(() => state.view === "map" && drawn && drawPlot()).observe($("#plot"));
}
