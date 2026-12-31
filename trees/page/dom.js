// Small helpers. Text from models and people only ever enters the page as text.

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

// Writing helpers in the browser send what is typed to their own servers. These marks keep them off.
export const PRIVATE = { "data-gramm": "false", "data-gramm_editor": "false", "data-enable-grammarly": "false", "data-lt-active": "false", spellcheck: "false" };

export function el(tag, properties = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(properties)) {
    if (name.startsWith("aria-")) node.setAttribute(name, value);
    else if (value === undefined || value === null || value === false) continue;
    else if (name.startsWith("on")) node[name] = (node.acts ??= {})[name] = value;
    else if (name === "class") node.className = value;
    else if (name === "style") node.style.cssText = value;
    else if (name in node && typeof value !== "string") node[name] = value;
    else node.setAttribute(name, value === true ? "" : value);
  }
  node.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined));
  return node;
}

const SVG = "http://www.w3.org/2000/svg";

// The same for the parts of a drawing.
export function shape(tag, properties = {}, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(properties)) {
    if (value === undefined || value === null) continue;
    if (name.startsWith("on")) node[name] = (node.acts ??= {})[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined));
  return node;
}

const PATHS = {
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  close: "M6 6l12 12M18 6L6 18",
  library: "M4 7h16M4 12h16M4 17h10",
  save: "M6 4h12v16l-6-4.5L6 20z",
  open: "M7 14.5l5-5 5 5",
  stop: "M7 7h10v10H7z",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  edit: "M5 19l1-4L16 5l3 3L9 18z",
  trash: "M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13",
  check: "M5 12.5l4.5 4.5L19 7.5",
  again: "M19 12a7 7 0 11-2-5l2 2M19 4v5h-5",
  more: "M5 12h13M13 7l5 5-5 5",
  download: "M12 4v11M7 11l5 5 5-5M5 20h14",
  fit: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  table: "M4 5h16v14H4zM4 10h16M4 14.5h16M10 5v14",
  tune: "M4 7h9M17 7h3M15 4.5v5M4 17h3M11 17h9M9 14.5v5",
  read: "M4 6h16M4 10.5h16M4 15h11M4 19.5h7",
  questions: "M9.2 9.2a2.9 2.9 0 115 2c-1.3 1.1-2.2 1.6-2.2 3.1M12 17.6v.2M12 3a9 9 0 100 18 9 9 0 000-18z",
  measures: "M4 7h16M4 12h16M4 17h16M8 5.2v3.6M16 10.2v3.6M11 15.2v3.6",
  map: "M4 4v16h16M9 14.5v.2M12.5 8.5v.2M16 12v.2M17.5 6.5v.2M13 15.5v.2",
  grow: "M4 12h4c5 0 5-7 12-7M8 12h12M8 12c5 0 5 7 12 7",
  link: "M9.5 14.5l5-5M8 11l-2 2a3.5 3.5 0 005 5l2-2M16 13l2-2a3.5 3.5 0 00-5-5l-2 2",
  anchor: "M12 21v-6M7 4h10l-1.6 5.5L18 13H6l2.6-3.5z",
};

export const icon = (name) => shape("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, shape("path", { d: PATHS[name] }));

// Make the children of a node look like the wanted ones, and keep what is there already. What stays can glide to its
// new size, keeps its focus, and does not flicker. Nodes with a `data-id` are matched by it, all others in order.
export function patch(parent, ...children) {
  const wanted = children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false && child !== "").map((child) => (child instanceof Node ? child : document.createTextNode(child)));
  const old = [...parent.childNodes];
  const named = new Map(old.filter((node) => node.dataset?.id).map((node) => [node.dataset.id, node]));
  const others = old.filter((node) => !node.dataset?.id);
  wanted.forEach((next, index) => {
    const id = next.dataset?.id;
    const at = id ? -1 : others.findIndex((node) => node.nodeName === next.nodeName);
    const held = id ? named.get(id) : others.splice(at, at < 0 ? 0 : 1)[0];
    const node = held && held.nodeName === next.nodeName ? morph(held, next) : next;
    if (parent.childNodes[index] !== node) parent.insertBefore(node, parent.childNodes[index] ?? null);
  });
  while (parent.childNodes.length > wanted.length) parent.lastChild.remove();
}

function morph(node, next) {
  if (node === next) return node;
  if (node.nodeType === Node.TEXT_NODE) {
    if (node.data !== next.data) node.data = next.data;
    return node;
  }
  for (const { name } of [...node.attributes]) if (!next.hasAttribute(name)) node.removeAttribute(name);
  for (const { name, value } of next.attributes) if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  for (const name of Object.keys({ ...node.acts, ...next.acts })) node[name] = next.acts?.[name] ?? null;
  node.acts = next.acts;
  if ("value" in node && node !== document.activeElement && node.value !== next.value) node.value = next.value;
  if (node.nodeName !== "TEXTAREA") patch(node, [...next.childNodes]);
  return node;
}
