// The Markdown that models write, as page elements. Anything else stays as the text it is.

import { el } from "./dom.js";

const FENCE = /^\s*(```+|~~~+)\s*([\w+-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*$/;
const ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s*>\s?(.*)$/;
const ROW = /^\s*\|.*\|\s*$/;
const DIVIDER = /^\s*\|(\s*:?-+:?\s*\|)+\s*$/;
const INLINE =
  /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__(?!\w)|\*(?=[^\s*])([^*]*?[^\s*])\*(?!\*)|(?<!\w)_(?=[^\s_])([^_]*?[^\s_])_(?!\w)|~~(?=\S)([\s\S]*?\S)~~|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/;

export function markdown(text) {
  return blocks(text.split("\n"));
}

function blocks(lines) {
  const out = document.createDocumentFragment();
  let n = 0;
  while (n < lines.length) {
    const line = lines[n];
    let match;
    if (!line.trim()) n += 1;
    else if ((match = FENCE.exec(line))) {
      const [, fence, language] = match;
      let end = n + 1;
      while (end < lines.length && lines[end].trim() !== fence) end += 1;
      out.append(el("pre", { "data-language": language || null }, el("code", {}, lines.slice(n + 1, end).join("\n"))));
      n = end + 1;
    } else if ((match = HEADING.exec(line))) {
      out.append(el(`h${Math.min(6, match[1].length + 2)}`, {}, inline(match[2])));
      n += 1;
    } else if (RULE.test(line)) {
      out.append(el("hr"));
      n += 1;
    } else if (QUOTE.test(line)) {
      const quoted = [];
      while (n < lines.length && (match = QUOTE.exec(lines[n]))) quoted.push(match[1]), (n += 1);
      out.append(el("blockquote", {}, blocks(quoted)));
    } else if (ROW.test(line) && DIVIDER.test(lines[n + 1] ?? "")) {
      const rows = [];
      while (n < lines.length && ROW.test(lines[n])) rows.push(lines[n]), (n += 1);
      out.append(table(rows));
    } else if (ITEM.test(line)) {
      const start = n;
      n += 1;
      while (n < lines.length && (ITEM.test(lines[n]) || /^\s+\S/.test(lines[n]) || (!lines[n].trim() && /^\s+\S|^\s*([-*+]|\d{1,3}[.)])\s/.test(lines[n + 1] ?? "")))) n += 1;
      out.append(list(lines.slice(start, n)));
    } else {
      const start = n;
      n += 1;
      while (n < lines.length && lines[n].trim() && ![FENCE, HEADING, RULE, QUOTE, ITEM].some((kind) => kind.test(lines[n]))) n += 1;
      out.append(el("p", {}, inline(lines.slice(start, n).join("\n"))));
    }
  }
  return out;
}

function list(lines) {
  const [, indent, sign] = ITEM.exec(lines[0]);
  const ordered = /\d/.test(sign);
  const items = [];
  for (const line of lines) {
    const match = ITEM.exec(line);
    if (match && match[1].length <= indent.length) items.push([match[3]]);
    else items.at(-1).push(line.replace(new RegExp(`^\\s{0,${indent.length + sign.length + 1}}`), ""));
  }
  const node = el(ordered ? "ol" : "ul", {}, items.map((item) => {
    const [first, ...rest] = item;
    return el("li", {}, inline(first), rest.length ? blocks(rest) : null);
  }));
  if (ordered) node.start = Number.parseInt(sign, 10);
  return node;
}

function table(rows) {
  const cells = (row) => row.trim().slice(1, -1).split("|").map((cell) => inline(cell.trim()));
  return el("div", { class: "scroll" }, el("table", {},
    el("thead", {}, el("tr", {}, cells(rows[0]).map((cell) => el("th", {}, cell)))),
    el("tbody", {}, rows.slice(2).map((row) => el("tr", {}, cells(row).map((cell) => el("td", {}, cell)))))));
}

function inline(text) {
  const out = document.createDocumentFragment();
  let match;
  while ((match = INLINE.exec(text))) {
    out.append(text.slice(0, match.index));
    const [whole, ticks, code, bold, bold2, slanted, slanted2, struck, label, address] = match;
    if (ticks) out.append(el("code", {}, code));
    else if (bold ?? bold2) out.append(el("strong", {}, inline(bold ?? bold2)));
    else if (slanted ?? slanted2) out.append(el("em", {}, inline(slanted ?? slanted2)));
    else if (struck) out.append(el("s", {}, inline(struck)));
    else out.append(el("a", { href: address, target: "_blank", rel: "noreferrer" }, label));
    text = text.slice(match.index + whole.length);
  }
  out.append(text);
  return out;
}
