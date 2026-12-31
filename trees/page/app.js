// Ties the parts of the page together: each draws itself from the state, once per change.

import { drawTree, SHOWN, watchTree } from "./canvas.js";
import { newChat, saveNow } from "./chat.js";
import { drawComposer, watchComposer } from "./composer.js";
import { $, $$, el, fillIcons, press } from "./dom.js";
import { drawHere } from "./here.js";
import { BUSY, drawLibrary, refreshLibrary, savePrompt } from "./library.js";
import { drawMap, openMap, watchMap } from "./map.js";
import { DARKEST, decimal } from "./numbers.js";
import { drawNumbers } from "./numbers-panel.js";
import { drawRead, watchRead } from "./read.js";
import { countSystem, drawModel, drawSettings, refresh, watchSettings } from "./settings.js";
import { defaultSystem, isBusy, modelName, onChange, set, state } from "./state.js";
import { toast, watchToast } from "./toast.js";
import { watchTokens } from "./tokens.js";
import { preload, stop } from "./write.js";

const TABS = ["here", "numbers", "settings"];

function drawFrame() {
  const isEmpty = !Object.keys(state.chat.messages).length;
  press($("#views"), (button) => button.dataset.view === state.view);
  press($("#colours"), (button) => button.dataset.colour === state.colour);
  $("#read").hidden = state.view !== "read" || isEmpty;
  $("#tree").hidden = state.view !== "tree" || isEmpty;
  $("#map").hidden = state.view !== "map";
  $("#tools").hidden = isEmpty || state.view === "map";
  const isHeat = state.colour === "surprisal" || state.colour === "entropy";
  $("#scale").hidden = !isHeat;
  $("#scale").className = state.colour;
  $("#scale-top").textContent = `${decimal(DARKEST, state.unit)}+ ${state.unit}`;
  $("#markers-label").hidden = state.view !== "read" || state.colour === "text";
  $("#markers").checked = state.markers;
  $("#shown-label").hidden = state.view !== "tree";
  $("#shown").value = state.shown;
  drawKeep();
  for (const tab of TABS) $(`#${tab}`).hidden = state.tab !== tab;
  for (const button of $$("#tabs button")) button.setAttribute("aria-selected", button.dataset.tab === state.tab);
}

// One switch per model that wrote a reply in this chat.
function drawKeep() {
  const models = [...new Set(Object.values(state.chat.messages).map((message) => message.model).filter(Boolean))];
  $("#keep").hidden = models.length < 2 || state.view !== "tree";
  $("#keep").replaceChildren(...models.map((model) => el("button", { "aria-pressed": !state.hidden.has(model), onclick: () => { if (!state.hidden.delete(model)) state.hidden.add(model); set({ spot: null }); } }, modelName(model))));
}

function watchFrame() {
  for (const button of $$("#views button")) button.addEventListener("click", () => { set({ view: button.dataset.view }); if (state.view === "map") openMap(); });
  for (const button of $$("#colours button")) button.addEventListener("click", () => set({ colour: button.dataset.colour }));
  for (const button of $$("#tabs button")) button.addEventListener("click", () => set({ tab: button.dataset.tab }));
  $("#markers").addEventListener("change", (event) => set({ markers: event.target.checked }));
  $("#shown").append(...Object.entries(SHOWN).map(([key, name]) => el("option", { value: key }, name)));
  $("#shown").addEventListener("change", (event) => set({ shown: event.target.value }));
  $("#new-chat").addEventListener("click", () => (isBusy() ? toast(BUSY) : (newChat(), drawLibrary(), closeDrawers(), $("#start-prompt").focus())));
  $("#save-system").addEventListener("click", () => { const text = $("#system").value; if (text.trim()) savePrompt("system", text); });
  for (const side of ["side", "panel"]) $(`#open-${side}`).addEventListener("click", () => document.body.classList.toggle(`${side}-open`));
  for (const button of $$("aside .close")) button.addEventListener("click", closeDrawers);
  $("#shade").addEventListener("click", closeDrawers);
  document.addEventListener("token", () => set({ tab: "numbers" }));
  document.addEventListener("saved", refreshLibrary);
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || $("dialog[open]")) return;
    if (isBusy()) stop();
    else closeDrawers();
  });
  addEventListener("beforeunload", () => { if (Object.keys(state.chat.messages).length) saveNow(); });
}

const closeDrawers = () => document.body.classList.remove("side-open", "panel-open");

fillIcons();
newChat();
for (const watch of [watchFrame, watchTokens, watchToast, watchRead, watchTree, watchMap, watchComposer, watchSettings]) watch();
for (const draw of [drawFrame, drawModel, drawSettings, drawComposer, drawRead, drawTree, drawMap, drawHere, drawNumbers]) onChange(draw);
await Promise.all([refresh(), refreshLibrary()]);
$("#system").value = state.system ?? defaultSystem();
countSystem();
if (state.view === "map") openMap();
if (state.models.find((model) => model.key === state.model)?.ready) preload();
