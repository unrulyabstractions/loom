// Panels float over the board. Each springs open on a click, can be dragged anywhere, and is closed again. A side
// holds one at a time. One that was dragged away has left its side, so another can open there.

import { $, $$, el, icon, patch } from "./dom.js";
import { changed, onChange } from "./state.js";

const EDGE = { side: 24, top: 44, foot: 116 };
const NARROW = 760;
const LEAVES_MS = 200;
const known = new Map(); // name -> { title, side, draw, onOpen }
const open = new Map(); // name -> { node, x, y }

let makeRoom = () => {};

export const onRoom = (act) => (makeRoom = act);
export const addPanel = (name, panel) => known.set(name, panel);
export const isOpen = (name) => open.has(name);

export function togglePanel(name, isWanted = !open.has(name)) {
  if (isWanted === open.has(name)) return;
  if (isWanted) show(name);
  else hide(name);
  if (known.get(name).side !== "dock") makeRoom();
  changed();
}

export function closeLast() {
  const last = [...open.keys()].at(-1);
  if (last) togglePanel(last, false);
  return Boolean(last);
}

function show(name) {
  const panel = known.get(name);
  for (const [other, { x, y }] of open) if (known.get(other).side === panel.side && !x && !y) hide(other);
  const node = el("section", { class: `panel at-${panel.side} new`, id: `panel-${name}`, "aria-label": panel.title },
    el("header", {}, el("h2", {}, panel.title), el("div", { class: "head" }), el("button", { class: "icon", "aria-label": "Close", onclick: () => togglePanel(name, false) }, icon("close"))),
    el("div", { class: "body" }), el("footer", {}));
  const held = { node, x: 0, y: 0 };
  open.set(name, held);
  $("#panels").append(node);
  requestAnimationFrame(() => requestAnimationFrame(() => node.classList.remove("new")));
  $("header", node).addEventListener("pointerdown", (event) => event.target.closest("button, input") || drag(event, held));
  panel.onOpen?.();
}

function hide(name) {
  const { node } = open.get(name);
  open.delete(name);
  node.classList.add("gone");
  setTimeout(() => node.remove(), LEAVES_MS);
}

function drag(down, held) {
  if (innerWidth < NARROW) return;
  down.preventDefault();
  const [x, y] = [held.x - down.clientX, held.y - down.clientY];
  held.node.classList.add("held");
  $("#panels").append(held.node);
  const move = (event) => {
    [held.x, held.y] = [x + event.clientX, y + event.clientY];
    held.node.style.translate = `${held.x}px ${held.y}px`;
  };
  const drop = () => {
    held.node.classList.remove("held");
    if (Math.hypot(held.x, held.y) < 24) (held.x = held.y = 0), (held.node.style.translate = "");
    makeRoom();
    removeEventListener("pointermove", move);
    removeEventListener("pointerup", drop);
  };
  addEventListener("pointermove", move);
  addEventListener("pointerup", drop);
}

// The room at each edge of the window that something covers.
export function insets() {
  const room = { left: EDGE.side + 16, right: EDGE.side + 16, top: EDGE.top, bottom: EDGE.foot };
  const models = $("#stages");
  if (!models.hidden) room.top = models.getBoundingClientRect().bottom + EDGE.top;
  for (const [name, { node, x, y }] of open) {
    if (x || y) continue;
    const { side } = known.get(name);
    if (innerWidth < NARROW) room.bottom = Math.max(room.bottom, node.offsetHeight + 90);
    else if (side in room) room[side] = Math.max(room[side], node.offsetWidth + EDGE.side * 2);
  }
  return room;
}

function drawPanels() {
  for (const [name, { node }] of open) {
    const { head = null, body = null, foot = null, title = known.get(name).title } = known.get(name).draw($(".body", node)) ?? {};
    $("h2", node).textContent = title;
    patch($(".head", node), head);
    patch($(".body", node), body);
    patch($("footer", node), foot);
  }
}

export function watchPanels() {
  onChange(drawPanels);
  // A popover closes with a click beside it.
  document.addEventListener("pointerdown", (event) => {
    for (const name of open.keys()) if (known.get(name).side === "dock" && !event.target.closest(`#panel-${name}, [data-panel="${name}"]`)) togglePanel(name, false);
  });
}

// ---- Small parts that several panels use ----

export const pills = (options, chosen, choose, label) =>
  el("div", { class: "pills", role: "group", "aria-label": label }, Object.entries(options).map(([key, name]) => el("button", { "aria-pressed": key === chosen, onclick: () => choose(key) }, name)));

export const toggle = (name, isOn, change, tip) =>
  el("button", { class: "switch", role: "switch", "aria-checked": isOn, "data-tip": tip, onclick: () => change(!isOn) }, el("i"), name);

export const act = (name, label, onclick, more = {}) =>
  el("button", { class: "icon", "aria-label": label, "data-tip": label, ...more, onclick: (event) => { event.stopPropagation(); onclick(event); } }, icon(name));

export const note = (text) => el("p", { class: "note" }, text);

export const pressedIn = (group) => $$("[aria-pressed=true]", group);
