// The tree, drawn from left to right. An edge is as thick as the token it leads to is likely.

import { goToSpot } from "./chat.js";
import { axisColour, coreOf, questionsOf } from "./axes.js";
import { dominant } from "./behavior.js";
import { $, $$, el, icon } from "./dom.js";
import { likenessOf, MEASURES } from "./likeness.js";
import { decimal, percent, totals } from "./numbers.js";
import { alphabetOf, isBusy, keep, modelName, state } from "./state.js";
import { spans } from "./tokens.js";
import { pointOf, points, sameSpot, samplesAt } from "./tree.js";
import { grow } from "./write.js";

const GAP = { x: 64, perLeaf: 9, mostX: 240, y: 14 }; // a wide fan needs a longer way to spread
const EDGE = { thin: 1.5, thick: 15 };
const LONGEST = 70; // tokens on a card
const LINES = { few: 2, most: 9, room: 54 }; // the more cards end the tree, the fewer lines each gets
const REDRAW_MS = 160; // while replies are being written
const [NEAREST, FARTHEST] = [1.6, 0.08];
const READABLE = 0.4; // a large tree is not made smaller than this to fit
const SVG = "http://www.w3.org/2000/svg";

let all = [];
let view = { x: 40, y: 40, scale: 1 };
let framed = null; // the chat that was fitted into the window
let lastDrawn = 0;
let late = null;
let grown = 0; // how many messages the tree had when it was last fitted. NaN while more are written
let isMoved = false; // by hand, so that a growing tree must not move it back

export const SHOWN = { chance: "Probability", surprisal: "Mean surprisal", ...Object.fromEntries(Object.entries(MEASURES).map(([key, { name }]) => [key, name])) };

export function drawTree() {
  if (state.view !== "tree" || !state.chat) return;
  const isWriting = Boolean(state.run?.keys.size);
  const replies = isWriting ? NaN : Object.keys(state.chat.messages).length;
  clearTimeout(late);
  if (isWriting && performance.now() - lastDrawn < REDRAW_MS) {
    late = setTimeout(drawTree, REDRAW_MS);
    return;
  }
  all = points(state.chat, state.readings, alphabetOf, keep);
  const chosen = pointOf(all, state.spot);
  const cards = all.map((point) => [point, card(point, point === chosen)]);
  const ends = all.filter((point) => !point.above).reduce((sum, root) => sum + leaves(root), 0) || 1;
  const lines = Math.max(LINES.few, Math.min(LINES.most, Math.round(LINES.room / ends)));
  $("#points").style.setProperty("--lines", lines);
  $("#points").classList.toggle("wide", lines < 5);
  $("#points").replaceChildren(...cards.map(([, node]) => node));
  for (const [point, node] of cards) [point.width, point.height] = [node.offsetWidth, node.offsetHeight];
  let top = 0;
  for (const root of all.filter((point) => !point.above)) top += place(root, 0, top) + 4 * GAP.y;
  for (const [point, node] of cards) node.style.translate = `${point.x}px ${point.y}px`;
  drawEdges(chosen);
  drawLegend();
  if (framed !== state.chat.id && all.length) fitAll();
  else if (grown !== replies && !isMoved) fitAll();
  grown = replies;
  lastDrawn = performance.now();
}

const leaves = (point) => (point.below.length ? point.below.reduce((sum, next) => sum + leaves(next), 0) : 1);

// Give a point and all below it their places. Returns the height they take together.
function place(point, x, top) {
  point.x = x;
  let height = 0;
  for (const next of point.below) height += place(next, x + point.width + Math.min(GAP.mostX, GAP.x + GAP.perLeaf * leaves(point)), top + height) + GAP.y;
  height -= point.below.length ? GAP.y : 0;
  const extra = (point.height - height) / 2;
  if (point.below.length && extra > 0) for (const next of point.below) move(next, extra);
  const [first, last] = [point.below[0], point.below.at(-1)];
  const middle = first ? (first.y + first.height / 2 + last.y + last.height / 2) / 2 : top + point.height / 2;
  const whole = Math.max(height, point.height);
  point.y = Math.min(top + whole - point.height, Math.max(top, middle - point.height / 2));
  return whole;
}

function move(point, by) {
  point.y += by;
  for (const next of point.below) move(next, by);
}

function card(point, isChosen) {
  const isPrompt = point.kind === "prompt";
  const node = el("div", { class: `point ${point.kind}${isChosen ? " chosen" : ""}`, "data-point": point.id });
  if (isPrompt) node.append(el("small", {}, state.chat.plain ? "Text" : "Prompt"), el("div", { class: "words" }, point.message.content || "(the text goes on)"));
  else {
    const shown = point.tokens.filter((token) => !token.marker).slice(0, LONGEST);
    const more = point.tokens.length - shown.length - (point.tokens.at(-1).marker ? 1 : 0);
    const isGiven = Boolean(point.tokens[0].given) && point.through.every((reply) => reply.given >= point.spot.depth);
    node.classList.toggle("given", isGiven);
    if (!point.below.length && point.through.some((reply) => state.run?.keys.has(reply.key))) node.classList.add("writing");
    const words = spans(shown, point.spot.reply, point.start).flat();
    if (words.length && state.colour !== "tokens") words[0].textContent = words[0].textContent.trimStart();
    node.append(el("div", { class: `words ${state.colour}` }, words, more > 0 ? el("i", {}, ` … ${more} more`) : null));
    if (point.ends.some((reply) => reply.reason === "stop")) node.append(el("span", { class: "end", title: "A reply ends here" }, "⊤"));
  }
  const replies = point.through.length;
  const isFork = point.below.length > 1;
  const foot = [];
  if (replies > 1 || isFork) foot.push(el("b", {}, `${replies} ${replies === 1 ? "reply" : "replies"}`));
  if (!isPrompt && replies === 1 && modelsShown() > 1) foot.push(modelName(point.through[0].model));
  const value = shownValue(point);
  if (value !== null) foot.push(value);
  if (foot.length) node.append(el("div", { class: "foot" }, foot.flatMap((part, index) => (index ? [" · ", part] : [part]))));
  const bars = behaviorBars(point);
  if (bars) node.append(bars);
  if (!isBusy()) node.append(el("button", { class: "icon grow", title: "Grow more replies from the end of this card", "aria-label": "Grow from here", onclick: (event) => { event.stopPropagation(); growFrom(point); } }, icon("plus")));
  return node;
}

const modelsShown = () => new Set(all.flatMap((point) => point.through.map((reply) => reply.model))).size;

function shownValue(point) {
  const samples = samplesAt(point);
  if (state.shown === "chance") return null; // it stands on the edge
  if (state.shown === "surprisal") {
    const sum = point.kind === "text" && totals({ tokens: point.tokens });
    return sum ? `${decimal(sum.crossEntropy, state.unit)} ${state.unit}` : null;
  }
  const found = samples.length > 1 ? likenessOf(point.spot, samples)?.[state.shown] : null;
  return found === null || found === undefined ? null : `${SHOWN[state.shown].toLowerCase()} ${found.toFixed(2)}`;
}

// The default behavior at a point, one bar per question. The line in the middle marks one half.
function behaviorBars(point) {
  const samples = samplesAt(point);
  const core = coreOf(samples);
  if (!core) return null;
  return el("div", { class: "bars", title: `The mean over ${samples.length} ${samples.length === 1 ? "reply" : "replies"} drawn from here on` }, core.map((score, axis) =>
    el("span", { title: `${questionsOf()[axis]} ${percent(score)}` }, el("i", { style: `width:${100 * score}%;background:${axisColour(axis)}` }))));
}

function drawEdges(chosen) {
  const onPath = new Set();
  for (let point = chosen; point; point = point.above) onPath.add(point);
  const lines = [];
  const labels = [];
  for (const point of all) {
    if (!point.above) continue;
    const from = { x: point.above.x + point.above.width, y: point.above.y + point.above.height / 2 };
    const to = { x: point.x, y: point.y + point.height / 2 };
    const bend = (to.x - from.x) / 2;
    const line = document.createElementNS(SVG, "path");
    line.setAttribute("d", `M${from.x} ${from.y}C${from.x + bend} ${from.y} ${to.x - bend} ${to.y} ${to.x} ${to.y}`);
    line.setAttribute("stroke-width", EDGE.thin + (point.chance ?? 0) * EDGE.thick);
    const core = coreOf(samplesAt(point));
    const axis = core ? dominant(core) : -1;
    if (axis >= 0) line.style.stroke = axisColour(axis);
    line.setAttribute("class", onPath.has(point) ? "on" : "");
    lines.push(line);
    if (point.chance !== null && point.kind === "text") {
      const text = document.createElementNS(SVG, "text");
      text.setAttribute("x", to.x - 8);
      text.setAttribute("y", to.y - 7 - (point.chance * EDGE.thick) / 2);
      text.textContent = percent(point.chance);
      labels.push(text);
    }
  }
  $("#edges").replaceChildren(...lines, ...labels);
}

function drawLegend() {
  const questions = questionsOf();
  const legend = $("#legend");
  legend.hidden = !questions.length || !all.some((point) => coreOf(samplesAt(point)));
  legend.replaceChildren(...questions.map((question, axis) => el("span", {}, el("i", { style: `background:${axisColour(axis)}` }), question)));
}

export function growFrom(point) {
  goToSpot(point.spot);
  grow(point.kind === "text" && point.tokens.at(-1).marker ? { ...point.spot, depth: point.spot.depth - 1 } : point.spot);
}

function show() {
  $("#canvas").style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
}

// Bring the whole tree into the window. Left to itself, the page keeps the text of a large tree readable.
function fitAll(smallest = READABLE) {
  if (!all.length) return;
  const box = $("#tree");
  const width = Math.max(...all.map((point) => point.x + point.width));
  const height = Math.max(...all.map((point) => point.y + point.height));
  const scale = Math.min(1, Math.max(smallest, Math.min((box.clientWidth - 80) / width, (box.clientHeight - 110) / height)));
  const isTall = height * scale > box.clientHeight - 80;
  const root = all[0];
  view = {
    scale,
    x: Math.max(30, (box.clientWidth - width * scale) / 2),
    y: isTall ? box.clientHeight / 2 - (root.y + root.height / 2) * scale : (box.clientHeight - height * scale) / 2,
  };
  framed = state.chat.id;
  isMoved = false;
  show();
}

function zoom(factor, x = $("#tree").clientWidth / 2, y = $("#tree").clientHeight / 2) {
  const scale = Math.min(NEAREST, Math.max(FARTHEST, view.scale * factor));
  view = { scale, x: x - ((x - view.x) * scale) / view.scale, y: y - ((y - view.y) * scale) / view.scale };
  show();
}

function bringIn(point) {
  const box = $("#tree");
  const [left, top] = [point.x * view.scale + view.x, point.y * view.scale + view.y];
  const [right, bottom] = [left + point.width * view.scale, top + point.height * view.scale];
  if (left < 20) view.x += 60 - left;
  else if (right > box.clientWidth - 20) view.x -= right - box.clientWidth + 60;
  if (top < 20) view.y += 60 - top;
  else if (bottom > box.clientHeight - 20) view.y -= bottom - box.clientHeight + 60;
  show();
}

function step(key) {
  const here = pointOf(all, state.spot) ?? all[0];
  if (!here) return;
  const beside = here.above ? here.above.below : all.filter((point) => !point.above);
  const next = { ArrowLeft: here.above, ArrowRight: here.below[0], ArrowUp: beside[beside.indexOf(here) - 1], ArrowDown: beside[beside.indexOf(here) + 1] }[key];
  if (!next) return;
  goToSpot(next.spot);
  bringIn(next);
}

export function watchTree() {
  const box = $("#tree");
  let grip = null;
  box.addEventListener("wheel", (event) => {
    event.preventDefault();
    const place = box.getBoundingClientRect();
    if (event.ctrlKey || event.metaKey) zoom(Math.exp(-event.deltaY / 120), event.clientX - place.left, event.clientY - place.top);
    else (view.x -= event.deltaX), (view.y -= event.deltaY), show();
    isMoved = true;
  }, { passive: false });
  box.addEventListener("pointerdown", (event) => {
    if (event.button || event.target.closest("button, .point")) return;
    grip = [event.clientX - view.x, event.clientY - view.y];
    box.setPointerCapture(event.pointerId);
    box.classList.add("held");
    isMoved = true;
  });
  box.addEventListener("pointermove", (event) => {
    if (grip) (view.x = event.clientX - grip[0]), (view.y = event.clientY - grip[1]), show();
  });
  box.addEventListener("pointerup", () => ((grip = null), box.classList.remove("held")));
  box.addEventListener("click", (event) => {
    const point = all.find((one) => one.id === event.target.closest(".point")?.dataset.point);
    if (!point) return;
    const token = event.target.closest(".t");
    const isSame = sameSpot(state.spot, point.spot);
    // The first click chooses the card. A second one goes to the token itself.
    if (isSame && token) goToSpot({ ...point.spot, depth: Number(token.dataset.index) + 1 });
    else goToSpot(point.spot);
    box.focus({ preventScroll: true });
  });
  box.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key.startsWith("Arrow")) event.preventDefault(), step(event.key);
    else if (event.key === "g" && !isBusy()) growFrom(pointOf(all, state.spot) ?? all[0]);
    else if (event.key === "Enter") $('#views [data-view="read"]').click();
    else if (event.key === "f") fitAll(FARTHEST);
  });
  for (const button of $$("#zoom button")) button.addEventListener("click", () => ({ in: () => zoom(1.3), out: () => zoom(1 / 1.3), fit: () => fitAll(FARTHEST) })[button.dataset.zoom]());
  new ResizeObserver(() => (framed = null)).observe(box);
}
