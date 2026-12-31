// A short word at the bottom of the page, with a way back when something was undone.

import { $ } from "./dom.js";

const LASTS_MS = 6000;
let timer = null;
let undo = null;
let settle = null;

// `whenOver` runs once the way back is closed.
export function toast(text, back = null, whenOver = null) {
  finish();
  const box = $("#toast");
  $("span", box).textContent = text;
  $("button", box).hidden = !back;
  box.hidden = false;
  [undo, settle] = [back, whenOver];
  timer = setTimeout(finish, back ? LASTS_MS : LASTS_MS / 3);
}

export function finish() {
  clearTimeout(timer);
  settle?.();
  undo = settle = null;
  $("#toast").hidden = true;
}

export function watchToast() {
  $("#toast button").addEventListener("click", () => {
    settle = null;
    undo?.();
    finish();
  });
  addEventListener("pagehide", finish);
}
