// The board: the chat as trees of text, from left to right. Everything on it glides to its place.

import { axisColour, axisInk, coreOf, questionsOf, scoresOf } from "./axes.js";
import { dominant, forking, orientation } from "./behavior.js";
import { formOf, removeMessage, save, spotOf, staysIn } from "./chat.js";
import { $, el, icon, PRIVATE, shape } from "./dom.js";
import { savePrompt } from "./library.js";
import { likenessOf } from "./likeness.js";
import { candidateName, isPlainText, percent } from "./numbers.js";
import { insets, isOpen, onRoom, togglePanel } from "./panel.js";
import { changed, defaultSystem, isBusy, isEmpty, modelName, pickId, set, state } from "./state.js";
import { toast } from "./toast.js";
import { promptWords, systemWords } from "./template.js";
import { spans } from "./tokens.js";
import { look, pointOf, points, sameSpot, samplesAt, textOf } from "./tree.js";
import { placeOf, seat, typing } from "./typing.js";
import { useModel } from "./tune.js";
import { grow } from "./write.js";

const GAP = { x: 74, perEnd: 8, mostX: 230, y: 20, trees: 110 }; // a wide fan needs a longer way to spread
const EDGE = { thin: 1.2, thick: 11 };
const [SHORT, SHORT_END] = [10, 3]; // tokens: a stretch up to this long is written large, or an end up to this long
const GHOSTS = { most: 5, least: 0.01 };
const SETTLE_MS = 110;
const REDRAW_MS = 70; // while replies are written
const [NEAREST, FARTHEST, READABLE] = [2, 0.08, 0.6];
const HERO = { x: 0.06, y: 0.4, top: 84, tight: 860 }; // where the first words go, as shares of the window
const SCROLL_REST_MS = 250;
const TINTS = 6;
const MANY = 8; // replies, from where on each takes less room
const BLANK = { id: "blank", kind: "blank", below: [], through: [] };
const isCalm = matchMedia("(prefers-reduced-motion: reduce)");

// The system prompt of the next tree is written on the board too.
const systemBox = el("span", { class: "own system-box", contenteditable: "plaintext-only", role: "textbox", "aria-multiline": "true", "aria-label": "System prompt", ...PRIVATE, "data-hint": "No system prompt",
  oninput: () => set({ system: systemBox.textContent === "\n" ? "" : systemBox.textContent }),
  onkeydown: (event) => { if (event.key === "Escape" || (event.key === "Enter" && !event.shiftKey)) event.preventDefault(), event.stopPropagation(), typing.focus({ preventScroll: true }); } });

let all = [];
let chosen = null;
const items = new Map(); // a point's name -> { node, line, at, to, width, height, stamp, point }
const view = { x: 0, y: 0, scale: 1 };
const goal = { x: 0, y: 0, scale: 1 };
let opened = null; // the chat that is on the board
let grown = 0;
let isMoved = false; // by hand, so that a growing tree must not move it back
let wantsFocus = true;
let blank = null; // where on the board the next prompt goes, once someone clicked there
let lastDrawn = 0;
let late = null;
let frame = 0;
let lastFrame = 0;

// The chosen place, or the first one with replies to compare.
export function placeToMeasure() {
  if (state.spot && state.chat.messages[state.spot.prompt]) return state.spot;
  const known = all.filter((point) => state.chat.messages[point.spot.prompt]);
  return (known.find((point) => samplesAt(point).length > 1) ?? known[0])?.spot ?? null;
}

export function choose(spot) {
  wantsFocus = true;
  blank = null;
  set({ spot });
}

// Make room for a new prompt, at a place on the board or below all that is there.
export function openBlank(at = blankPlace()) {
  if (state.spot || isEmpty()) return;
  blank = at;
  wantsFocus = true;
  drawBoard();
}

export function blankPlace() {
  if (isEmpty()) return { x: 0, y: 0 };
  if (blank) return blank;
  const shown = [...items.values()].filter((item) => !item.point.id.startsWith("blank"));
  return { x: Math.min(...shown.map((item) => item.to.x)), y: Math.max(...shown.map((item) => item.to.y + item.height)) + GAP.trees };
}

export function drawBoard() {
  if (!state.chat) return;
  clearTimeout(late);
  const isWriting = Boolean(state.run?.keys.size);
  const wait = REDRAW_MS - (performance.now() - lastDrawn);
  if (isWriting && wait > 0) return void (late = setTimeout(drawBoard, wait));
  lastDrawn = performance.now();
  const hadFocus = document.activeElement === typing;
  const isOther = opened !== state.chat.id;
  if (isOther) for (const [id, item] of items) item.node.remove(), item.line?.remove(), items.delete(id);
  document.body.classList.toggle("empty", isEmpty());
  document.body.style.setProperty("--room", `${isTight() || state.plain ? room() : room() - items.get("blank-system")?.width - GAP.x || room()}px`);

  all = points(state.chat, state.readings, state.spot);
  chosen = pointOf(all, state.spot) ?? null;
  // A tree that just began is brought into view, wherever someone was before.
  if (chosen && !items.has(rootOf(chosen).id)) isMoved = false;
  const ghosts = chosen && !isBusy() ? ghostsAt(chosen) : [];
  const blanks = isEmpty() || (blank && !chosen && !isBusy()) ? [BLANK] : [];
  const roots = all.filter((point) => !point.above);
  // Every tree in the chat format starts with its system prompt.
  const heads = [...roots.filter((root) => !formOf(state.chat, root.message.key).plain).map((root) => ({ id: `${root.id}-system`, kind: "system", message: root.message, below: [root], through: [] })),
    ...(blanks.length && !state.plain ? [{ id: "blank-system", kind: "system", message: null, below: [BLANK], through: [] }] : [])];
  const headOf = new Map(heads.map((head) => [head.below[0].id, head]));
  const drawn = [...heads, ...all, ...ghosts, ...blanks];
  const stood = chosen && items.has(chosen.id) ? { ...items.get(chosen.id).to } : null;
  const blankAt = { prompt: items.get("blank")?.at, system: items.get("blank-system")?.at };
  document.body.classList.toggle("many", all.filter((point) => point.kind === "text" && !point.below.length).length > MANY);
  const names = new Set(drawn.map((point) => point.id));
  for (const [id, item] of items) if (!names.has(id)) leave(id, item);
  for (const point of drawn) dress(point, point.above ?? headOf.get(point.id));
  seat(chosen ? $(".face", items.get(chosen.id).node) : items.get("blank") && $(".face", items.get("blank").node), chosen);
  // The keys belong to the board unless something else has them.
  if (hadFocus || wantsFocus || document.activeElement === document.body) typing.focus({ preventScroll: true });
  wantsFocus = false;
  for (const point of drawn) { const item = items.get(point.id); [item.width, item.height] = [item.node.offsetWidth, item.node.offsetHeight]; }

  const kids = (point) => (point === chosen ? [...point.below, ...ghosts] : point.below);
  placeTrees(roots, headOf, kids);
  if (blanks.length) {
    const [own, system] = [items.get("blank"), items.get("blank-system")];
    own.to = { ...blankPlace() };
    if (system) system.to = isTight() ? { x: own.to.x, y: own.to.y - system.height - GAP.y } : { x: own.to.x - system.width - GAP.x, y: own.to.y + (own.height - system.height) / 2 };
  }
  for (const point of drawn) enter(items.get(point.id), blankAt);
  aim({ isOther, isWriting, stood });
  wake();
}

// The tokens that the model held likely after a point and that no reply took. Where the next replies would start
// another tree, these numbers would not hold for them.
function ghostsAt(point) {
  if (!staysIn(state.chat, point.spot)) return [];
  const { branches } = look(state.chat, state.readings, point.spot);
  const reply = branches[0]?.replies[0];
  const token = reply && state.readings.get(reply.key).tokens[point.spot.depth];
  const drawn = new Set(branches.map((branch) => branch.token.id));
  return (token?.top ?? []).filter(([id, , , logprob]) => !drawn.has(id) && Math.exp(logprob) >= GHOSTS.least).slice(0, GHOSTS.most)
    .map((candidate) => ({ id: `${point.id}~${candidate[0]}`, kind: "ghost", above: point, below: [], through: [], text: candidate[1], name: candidateName(candidate), isText: isPlainText(candidate), chance: Math.exp(candidate[3]) }));
}

// ---- What stands at each point ----

function dress(point, from) {
  let item = items.get(point.id);
  if (!item) {
    const node = el("div", { class: "node new", "data-point": point.id }, el("div", { class: "face" }));
    $("#world").append(node);
    item = { node, at: null, to: { x: 0, y: 0 }, stamp: "" };
    items.set(point.id, item);
    requestAnimationFrame(() => node.classList.remove("new"));
  }
  item.point = point;
  item.from = from?.id;
  if (from && !item.line) $("#lines").append((item.line = shape("path")));
  if (!from) item.line = item.line?.remove() ?? null;
  if (point.id === "blank-system" && document.activeElement !== systemBox && systemBox.textContent !== (state.system ?? defaultSystem())) systemBox.textContent = state.system ?? defaultSystem();
  const stamp = stampOf(point);
  if (item.stamp !== stamp) {
    item.stamp = stamp;
    const { classes, parts, outside } = lookOf(point);
    item.node.className = `node ${classes.filter(Boolean).join(" ")}${item.at ? "" : " new"}`;
    $(".face", item.node).replaceChildren(...parts.filter(Boolean));
    item.node.replaceChildren($(".face", item.node), ...outside.filter(Boolean));
  }
  if (item.line) paint(item, point);
  if (point.kind === "text") {
    const core = coreOf(samplesAt(point));
    const axis = core ? dominant(core) : -1;
    item.node.style.setProperty("--tint", axis >= 0 ? axisColour(axis) : tintOf(point) || "#cdbde0");
  }
}

// Whatever changes the look of a point is in here. The rest of the board is left alone.
function stampOf(point) {
  if (point.kind === "blank") return "blank";
  if (point.kind === "system") return `${point.message && nameOf(point.message)} ${state.colour} ${systemWords(point.message, point.message ? null : "").map((part) => part.textContent ?? part).join("|")}`;
  if (point.kind === "ghost") return `ghost ${point.chance} ${isBusy()}`;
  const samples = samplesAt(point);
  return JSON.stringify([
    point === chosen, point.tokens.length, point.tokens.at(-1)?.id, point.through.length, point.below.length, samples.length,
    state.colour, state.special, state.unit, isBusy(), point.message ? promptWords(point.message).map((part) => part.textContent) : null, point.ends.map((reply) => reply.reason),
    coreOf(samples), referenceCore(), questionsOf(), shownAt(point, samples), point.kind === "prompt" && nameOf(point.message),
    point.through.some((reply) => state.run?.keys.has(reply.key)), isOpen("map") || isOpen("measures"), pickable(point).map((key) => state.picked.has(pickId(key))), point.above === chosen, point.chance,
  ]);
}

function lookOf(point) {
  if (point.kind === "blank") return { classes: ["blank"], parts: [], outside: [] };
  if (point.kind === "system") return { classes: ["prompt", "system"], parts: [el("div", { class: `words ${state.colour}` }, systemWords(point.message, point.message ? null : systemBox))], outside: point.message ? [nameTag(point.message)] : [] };
  if (point.kind === "ghost") {
    const button = el("button", { disabled: isBusy() || !point.isText, "data-tip": point.isText ? "Grow from this token" : "This token is not text, so nothing can grow from it" }, point.isText ? point.text.replaceAll("\n", "↵").trim() || "␣" : el("span", { class: "t marker" }, point.name));
    return { classes: ["ghost"], parts: [button], outside: [el("span", { class: "chance" }, percent(point.chance))] };
  }
  const isChosen = point === chosen;
  const isPrompt = point.kind === "prompt";
  const isWriting = point.through.some((reply) => state.run?.keys.has(reply.key)) && !point.below.length;
  const samples = samplesAt(point);
  const core = coreOf(samples);
  const axis = core ? dominant(core) : -1;
  const isLong = !isPrompt && point.tokens.length > (point.below.length ? SHORT : SHORT_END);
  const text = wordsOf(point, isChosen, isPrompt);
  // A long reply shows its newest lines while it is written. They stay in one box, so that the order of the words holds.
  const words = el("div", { class: `words ${state.colour}`, style: axis >= 0 && !isPrompt ? `--ink-here:${axisInk(axis)}` : null }, isWriting && isLong && !isChosen ? el("div", { class: "tail" }, text) : text);
  const outside = [
    point.above && point.chance !== null ? el("span", { class: "chance", "data-tip": `Probability of the first token. ${point.through.length} of ${point.above.through.length} replies go here` }, percent(point.chance), point.through.length > 1 ? el("b", {}, ` ×${point.through.length}`) : null) : null,
    isChosen && !isBusy() ? toolsOf(point) : null,
    isPrompt && !point.above && formOf(state.chat, point.message.key).plain ? nameTag(point.message) : null,
    pickOf(point),
  ];
  const value = shownAt(point, samples);
  return {
    classes: [isPrompt ? "prompt" : isLong ? "long" : "short", isChosen && "chosen", isWriting && "writing", axis >= 0 && "judged", point.above === chosen && "near", point.through.length > 1 && "fork"],
    parts: [words, barsOf(core, samples), value === null ? null : el("span", { class: "value" }, value)],
    outside,
  };
}

function wordsOf(point, isChosen, isPrompt) {
  if (isPrompt) return promptWords(point.message);
  const tokens = state.readings.get(point.spot.reply).tokens;
  const show = (from, to) => spans(tokens.slice(from, to), point.spot.reply, from).flat().filter((node) => state.special || !node.classList?.contains("marker"));
  let own = show(point.start, point.spot.depth);
  // Where the chat goes on, the model reads the end that the template writes, which the next card shows.
  const written = own.filter((node) => !node.classList?.contains("marker"));
  if (written.length && point.below.some((next) => next.kind === "prompt")) own = written;
  // The chosen reply can be read whole, with what comes before it in a lighter tone.
  const before = isChosen && !point.below.length && point.start ? el("span", { class: "before" }, show(0, point.start)) : null;
  if (own.length && state.colour === "text") {
    if (!before) own[0].textContent = own[0].textContent.trimStart();
    if (!isChosen) for (const node of own) node.textContent = node.textContent.replace(/\s*\n\s*/g, " ");
  }
  const isCut = !point.below.length && point.ends.some((reply) => reply.reason === "length");
  return [before, ...own, isCut ? cutOf(point.ends.find((reply) => reply.reason === "length")) : null].filter(Boolean);
}

// A reply that stopped at the length limit says so, and a click lets the model go on with it.
function cutOf(reply) {
  const most = reply.settings?.max_tokens;
  return el("button", { class: "cut", disabled: isBusy(), "aria-label": "Go on", "data-tip": `Stopped at the limit${most ? ` of ${most} tokens` : ""}. Click to go on`, onclick: (event) => {
    event.stopPropagation();
    grow(spotOf(state.chat, reply.key), { replies: 1 });
  } }, "…");
}

// The default behavior, one bar per question, or its orientation: how far it lies from the reference, to either side.
function barsOf(core, samples) {
  if (!core) return null;
  const reference = referenceCore();
  const values = reference ? orientation(core, reference) : core;
  const title = (value, axis) => `${questionsOf()[axis]} ${reference && value > 0 ? "+" : ""}${value.toFixed(2)}`;
  if (samples.length === 1 && !reference) {
    return el("div", { class: "dots" }, values.map((value, axis) => el("i", { class: value >= 0.5 ? "yes" : "", style: `--mark:${axisColour(axis)}`, title: title(value, axis) })));
  }
  return el("div", { class: `bars${reference ? " shift" : ""}` }, values.map((value, axis) =>
    el("span", { title: title(value, axis) }, el("i", { style: `--mark:${axisColour(axis)};width:${(reference ? 50 : 100) * Math.abs(value)}%;${reference ? `left:${50 + Math.min(0, value) * 50}%` : ""}` }))));
}

function referenceCore() {
  if (!state.reference || !state.chat.messages[state.reference.prompt]) return null;
  if (state.reference.reply && !state.readings.has(state.reference.reply)) return null;
  return coreOf(look(state.chat, state.readings, state.reference).samples);
}

// The measure that was put on the board, at every place where replies part.
function shownAt(point, samples) {
  if (!state.shown || samples.length < 2) return null;
  const found = likenessOf(point.spot, samples)?.[state.shown];
  return found === null || found === undefined ? null : found.toFixed(2);
}

const nameOf = (root) => modelName(formOf(state.chat, root.key).model);

// Every tree has the name of its model above it. A click takes that model, and the settings of the tree with it.
const nameTag = (root) => el("button", { class: "name-tag", "data-tip": "Go on with this model", onclick: (event) => {
  event.stopPropagation();
  useModel(formOf(state.chat, root.key));
  choose({ prompt: root.key, reply: null, depth: 0 });
} }, nameOf(root));

const pickable = (point) => (point.kind === "prompt" ? [point.message.key] : point.kind === "text" && !point.below.length ? point.ends.concat(point.ends.length ? [] : point.through).map((reply) => reply.key) : []);

function pickOf(point) {
  const keys = pickable(point);
  if (!keys.length || !(isOpen("map") || isOpen("measures"))) return null;
  const isOn = keys.every((key) => state.picked.has(pickId(key)));
  return el("button", { class: "pick", "aria-pressed": isOn, "aria-label": "Pick", title: "Pick for the map and the measures", onclick: (event) => {
    event.stopPropagation();
    for (const key of keys) isOn ? state.picked.delete(pickId(key)) : state.picked.add(pickId(key));
    changed();
  } }, isOn ? icon("check") : "");
}

function toolsOf(point) {
  const reply = point.kind === "text" && !point.below.length ? point.through[0] : null;
  const message = point.message ?? reply;
  const act = (name, label, onclick) => el("button", { class: "icon", title: label, "aria-label": label, onclick: (event) => { event.stopPropagation(); onclick(); } }, icon(name));
  const text = message?.content ?? textOf(state.readings.get(point.spot.reply).tokens.slice(0, point.spot.depth));
  return el("div", { class: "tools" },
    act("copy", "Copy", () => navigator.clipboard.writeText(text).then(() => toast("Copied"), () => toast("The browser did not allow it"))),
    point.message ? act("save", "Save this prompt", () => savePrompt("message", text)) : null,
    message ? act("trash", "Delete", () => toast("Deleted", removeMessage(message.key))) : null);
}

// ---- Where each point stands ----

// Every tree stands where its prompt was typed, and moves down where another is in its way.
function placeTrees(roots, headOf, kids) {
  const taken = [];
  let below = 0;
  for (const root of roots) {
    const head = headOf.get(root.id) ?? root;
    place(head, 0, 0, kids);
    const all = [];
    (function collect(point) { all.push(items.get(point.id)); kids(point).forEach(collect); })(head);
    const { to } = items.get(root.id);
    const at = root.message.at ?? { x: 0, y: taken.length ? below + GAP.trees : 0 };
    const [x, y] = [at.x - to.x, at.y - to.y];
    const box = { left: x, right: Math.max(...all.map((item) => item.to.x + item.width)) + x, top: Math.min(...all.map((item) => item.to.y)) + y, bottom: Math.max(...all.map((item) => item.to.y + item.height)) + y };
    let down = 0;
    for (const other of taken.sort((a, b) => a.top - b.top)) {
      const isInWay = box.left < other.right + GAP.x && box.right > other.left - GAP.x && box.top + down < other.bottom + GAP.trees / 2 && box.bottom + down > other.top - GAP.trees / 2;
      if (isInWay) down = other.bottom + GAP.trees / 2 - box.top;
    }
    for (const item of all) item.to = { x: item.to.x + x, y: item.to.y + y + down };
    taken.push({ ...box, top: box.top + down, bottom: box.bottom + down });
    below = Math.max(below, box.bottom + down);
  }
}

const ends = (point, kids) => (kids(point).length ? kids(point).reduce((sum, next) => sum + ends(next, kids), 0) : 1);

// Give a point and all below it their places. Returns the height they take together.
function place(point, x, top, kids) {
  const item = items.get(point.id);
  const below = kids(point);
  item.to.x = x;
  const nextX = x + item.width + (point.kind === "system" ? GAP.x : Math.min(GAP.mostX, GAP.x + GAP.perEnd * ends(point, kids)));
  let height = 0;
  for (const next of below) height += place(next, nextX, top + height, kids) + (next.kind === "ghost" ? GAP.y / 3 : GAP.y);
  height -= below.length ? GAP.y : 0;
  const extra = (item.height - height) / 2;
  if (below.length && extra > 0) for (const next of below) move(next, extra, kids);
  const written = point.below.length ? point.below : below;
  const [first, last] = [written[0], written.at(-1)].map((next) => next && items.get(next.id));
  const middle = first ? (first.to.y + first.height / 2 + last.to.y + last.height / 2) / 2 : top + item.height / 2;
  const whole = Math.max(height, item.height);
  item.to.y = Math.min(top + whole - item.height, Math.max(top, middle - item.height / 2));
  return whole;
}

function move(point, by, kids) {
  items.get(point.id).to.y += by;
  for (const next of kids(point)) move(next, by, kids);
}

// A new point comes out of the one before it. The first prompt stays where it was typed.
function enter(item, blankAt) {
  if (item.at) return;
  const from = item.point.above && items.get(item.point.above.id);
  if (from?.at) item.at = { x: from.at.x + from.width * 0.7, y: from.at.y + (from.height - item.height) / 2 };
  else item.at = { ...(blankAt[item.point.kind] ?? item.to) };
}

function leave(id, item) {
  items.delete(id);
  item.line?.remove();
  item.node.classList.add("gone");
  setTimeout(() => item.node.remove(), 220);
}

function paint(item, point) {
  const { line } = item;
  const isGhost = point.kind === "ghost";
  const core = isGhost ? null : coreOf(samplesAt(point));
  const axis = core ? dominant(core) : -1;
  line.setAttribute("class", isGhost ? "ghost" : isAbove(point, chosen) ? "on" : "");
  line.style.stroke = axis >= 0 ? axisColour(axis) : isGhost ? "" : tintOf(point);
  line.style.strokeWidth = isGhost ? 1 : EDGE.thin + (point.chance ?? 0) * EDGE.thick;
}

// Without answers to colour by, the ways that part first have a tint each.
function tintOf(point) {
  if (questionsOf().length && coreOf(samplesAt(point))) return "";
  let way = point;
  let tint = 0;
  for (let one = point; one.above; one = one.above) if (one.above.below.length > 1) [way, tint] = [one, one.above.below.indexOf(one)];
  return way.above?.below.length > 1 ? `var(--tint-${(tint % TINTS) + 1})` : "";
}

const rootOf = (point) => { let one = point; while (one.above) one = one.above; return one; };

// Where a new tree goes that starts like another one: right below that one.
export function placeUnder(prompt) {
  const own = all.find((point) => point.id === prompt);
  if (!own) return undefined;
  const root = rootOf(own);
  const tree = all.filter((point) => rootOf(point) === root).map((point) => items.get(point.id));
  return { x: items.get(root.id).to.x, y: Math.max(...tree.map((item) => item.to.y + item.height)) + GAP.trees };
}

function isAbove(point, other) {
  for (let one = other; one; one = one.above) if (one === point) return true;
  return false;
}

// ---- The window onto it ----

function aim({ isOther, isWriting, stood }) {
  const count = isWriting ? NaN : Object.keys(state.chat.messages).length;
  opened = state.chat.id;
  if (isOther) {
    isMoved = false;
    blank = null;
    if (isEmpty()) hero();
    else fitAll();
    Object.assign(view, goal);
  } else if (isEmpty()) hero();
  else if (count !== grown && !isMoved) fitAll();
  else if (stood) {
    const { to } = items.get(chosen.id);
    goal.x -= (to.x - stood.x) * goal.scale;
    goal.y -= (to.y - stood.y) * goal.scale;
  }
  grown = count;
}

const room = () => innerWidth - insets().left - insets().right;

// Whether the system prompt has to stand above the first words, because beside them there is too little room.
const isTight = () => isEmpty() && room() < HERO.tight;

function hero() {
  const system = items.get("blank-system");
  const x = Math.max(insets().left, isTight() ? 0 : innerWidth * HERO.x);
  if (system && isTight()) Object.assign(goal, { scale: 1, x, y: Math.max(HERO.top + system.height + GAP.y, innerHeight * HERO.y) });
  else Object.assign(goal, { scale: 1, x: x + (system ? system.width + GAP.x : 0), y: innerHeight * HERO.y });
}

// Bring what is at hand, or the whole board, into the part of the window that no panel covers. A large tree stays readable.
export function fitAll(least = READABLE, isWhole = !chosen) {
  // Of a chosen reply, only what grew from it. Of a chosen prompt, its tree.
  const isIn = (point) => (point.kind === "system" ? point.below[0] === chosen : isAbove(chosen, point));
  const shown = [...items.values()].filter(({ point }) => !point.id.startsWith("blank") && (isWhole || isIn(point)));
  if (!shown.length) return;
  const { left, right, top, bottom } = insets();
  const [x0, y0] = [Math.min(...shown.map((item) => item.to.x)), Math.min(...shown.map((item) => item.to.y))];
  const [x1, y1] = [Math.max(...shown.map((item) => item.to.x + item.width)), Math.max(...shown.map((item) => item.to.y + item.height))];
  const [width, height] = [innerWidth - left - right, innerHeight - top - bottom];
  const scale = Math.min(1, Math.max(least, Math.min(width / (x1 - x0), height / (y1 - y0))));
  const root = isWhole ? shown.find((item) => item.point.kind === "prompt" && !item.point.above) : items.get(chosen.id);
  const isTall = (y1 - y0) * scale > height;
  goal.scale = scale;
  goal.x = Math.max(left, left + (width - (x1 - x0) * scale) / 2) - x0 * scale;
  goal.y = isTall ? top + height / 2 - (root.to.y + root.height / 2) * scale : top + (height - (y1 - y0) * scale) / 2 - y0 * scale;
  isMoved = false;
  wake();
}

export function zoom(factor, x = innerWidth / 2, y = innerHeight / 2, isDirect = false) {
  const scale = Math.min(NEAREST, Math.max(FARTHEST, goal.scale * factor));
  Object.assign(goal, { scale, x: x - ((x - goal.x) * scale) / goal.scale, y: y - ((y - goal.y) * scale) / goal.scale });
  if (isDirect) Object.assign(view, goal);
  isMoved = true;
  wake();
}

function pan(x, y) {
  view.x += x, view.y += y, goal.x += x, goal.y += y;
  isMoved = true;
  wake();
}

export function bringIn(id = chosen?.id ?? "blank") {
  const item = items.get(id);
  if (!item) return;
  const { left, right, top, bottom } = insets();
  const [x, y] = [item.to.x * goal.scale + goal.x, item.to.y * goal.scale + goal.y];
  const [w, h] = [item.width * goal.scale, item.height * goal.scale];
  if (x < left) goal.x += left - x;
  else if (x + w > innerWidth - right) goal.x -= Math.min(x - left, x + w - innerWidth + right);
  if (y < top) goal.y += top - y;
  else if (y + h > innerHeight - bottom) goal.y -= Math.min(y - top, y + h - innerHeight + bottom);
  wake();
}

// Where the strands start on the screen: after the words that are typed, or after the prompt that is being read.
export function source() {
  const item = isEmpty() ? items.get("blank") : isBusy() && !state.run.keys.size && !all.some((point) => point.through.length) ? items.get(all[0]?.id) : null;
  if (!item?.at) return null;
  return { x: view.x + (item.at.x + item.width) * view.scale + 14, y: view.y + (item.at.y + item.height / 2) * view.scale, isWide: isEmpty() };
}

function wake() {
  if (frame) return;
  lastFrame = performance.now();
  frame = requestAnimationFrame(step);
}

// One frame: everything goes a share of the way that is left.
function step(now) {
  const share = isCalm.matches ? 1 : 1 - Math.exp(-Math.max(1, now - lastFrame) / SETTLE_MS);
  lastFrame = now;
  let isMoving = false;
  const glide = (at, to, key, close) => {
    const rest = to[key] - at[key];
    if (Math.abs(rest) > close) (at[key] += rest * share), (isMoving = true);
    else at[key] = to[key];
  };
  for (const item of items.values()) if (item.at) for (const key of ["x", "y"]) glide(item.at, item.to, key, 0.15);
  glide(view, goal, "x", 0.15), glide(view, goal, "y", 0.15), glide(view, goal, "scale", 0.0005);
  $("#world").style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  $("#world").style.setProperty("--grow", 1 / view.scale);
  for (const item of items.values()) {
    const { node, line, at, height } = item;
    if (!at) continue;
    node.style.translate = `${at.x}px ${at.y}px`;
    const from = line && items.get(item.from);
    if (!from?.at) continue;
    if (from.at.y + from.height < at.y && at.x < from.at.x + from.width / 2) {
      line.setAttribute("d", `M${at.x + 24} ${from.at.y + from.height}V${at.y}`);
      continue;
    }
    const [x1, y1, x2, y2] = [from.at.x + from.width + 6, from.at.y + from.height / 2, at.x - 8, at.y + height / 2];
    const bend = Math.max(20, (x2 - x1) / 2);
    line.setAttribute("d", `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`);
  }
  frame = isMoving ? requestAnimationFrame(step) : 0;
}

// ---- The hand and the keys ----

export function growHere() {
  if (isBusy()) return;
  const place = chosen ? placeOf(chosen) : placeToMeasure();
  if (place) grow(place);
}

// Arrow keys walk the tree.
export function walk(key) {
  const beside = chosen?.above ? chosen.above.below : all.filter((point) => !point.above);
  const place = beside.indexOf(chosen);
  const next = chosen ? { ArrowLeft: chosen.above, ArrowRight: chosen.below[0], ArrowUp: beside[place - 1], ArrowDown: beside[place + 1] }[key] : all[0];
  if (!next) return;
  choose(next.spot);
  requestAnimationFrame(() => requestAnimationFrame(() => bringIn()));
}

// A tree is moved by its first prompt.
function carry(root, x, y) {
  const { to } = items.get(root.id);
  root.message.at = { x: to.x + x, y: to.y + y };
  isMoved = true;
  save();
}

// The long text under the pointer that the wheel can scroll further, if there is one.
function scrollable({ target, deltaX, deltaY }) {
  const text = target.closest(".system .own, .chosen .own, .chosen .words");
  if (!text || Math.abs(deltaX) > Math.abs(deltaY)) return null;
  const rest = deltaY < 0 ? text.scrollTop : text.scrollHeight - text.clientHeight - text.scrollTop;
  return rest > 1 ? text : null;
}

export function watchBoard() {
  const board = $("#board");
  let grip = null;
  let wheel = { at: -Infinity, isText: false }; // one turn of the wheel moves either a text or the board
  board.addEventListener("wheel", (event) => {
    const isZoom = event.ctrlKey || event.metaKey;
    const isSameTurn = event.timeStamp - wheel.at < SCROLL_REST_MS;
    wheel = { at: event.timeStamp, isText: !isZoom && (isSameTurn ? wheel.isText : Boolean(scrollable(event))) };
    if (wheel.isText && scrollable(event)) return;
    event.preventDefault();
    if (isZoom) zoom(Math.exp(-event.deltaY / 100), event.clientX, event.clientY, true);
    else if (!wheel.isText) pan(-event.deltaX, -event.deltaY);
  }, { passive: false });
  board.addEventListener("pointerdown", (event) => {
    if (event.button || event.target.closest("button, .typing, .system-box")) return;
    const point = items.get(event.target.closest(".node")?.dataset.point)?.point;
    const root = point?.kind === "system" ? point.below[0] : point;
    grip = { x: event.clientX, y: event.clientY, root: root?.kind === "prompt" && !root.above ? root : null, isDragged: false };
  });
  addEventListener("pointermove", (event) => {
    if (!grip) return;
    const [x, y] = [event.clientX - grip.x, event.clientY - grip.y];
    if (!grip.isDragged && Math.hypot(x, y) < 5) return;
    grip = { ...grip, x: event.clientX, y: event.clientY, isDragged: true };
    board.classList.add("held");
    if (grip.root) carry(grip.root, x / view.scale, y / view.scale);
    else if (!isEmpty()) pan(x, y);
  });
  addEventListener("pointerup", () => { board.classList.remove("held"); setTimeout(() => (grip = null)); });
  board.addEventListener("click", (event) => {
    if (grip?.isDragged || event.target.closest(".tools, .pick, .typing, .system-box")) return;
    const point = items.get(event.target.closest(".node")?.dataset.point)?.point;
    if (point?.kind === "ghost") return void (!isBusy() && point.isText && grow(point.above.spot, { start: point.text }));
    if (!point && !isEmpty() && !isBusy()) {
      choose(null);
      state.spot = null;
      return openBlank({ x: (event.clientX - goal.x) / goal.scale, y: (event.clientY - goal.y) / goal.scale - 28 });
    }
    if (point?.kind === "system" && point.message) {
      set({ plain: false, system: formOf(state.chat, point.message.key).system });
      return togglePanel("tune", true);
    }
    if (point?.id === "blank-system") return systemBox.focus({ preventScroll: true });
    if (!point || point.kind === "blank") return typing.focus({ preventScroll: true });
    const token = event.target.closest(".t");
    // The first click chooses the card. A click on a word of the chosen card goes to that word, and parts it there.
    const isWord = point === chosen && token && token.dataset.key === point.spot.reply;
    if (isWord) choose({ ...point.spot, depth: Number(token.dataset.index) + 1 });
    else if (!sameSpot(state.spot, point.spot)) choose(point.spot);
    else typing.focus({ preventScroll: true });
  });
  onRoom(() => { if (isEmpty()) changed(); else if (isMoved) bringIn(); else fitAll(); });
  addEventListener("resize", () => { if (isEmpty()) changed(); else if (!isMoved) fitAll(); });
}
