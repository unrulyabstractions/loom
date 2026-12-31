// Ties the parts of the page together. Each draws itself from the state, once per change.

import { drawBoard, watchBoard } from "./board.js";
import { newChat, saveWaiting } from "./chat.js";
import { drawDock } from "./dock.js";
import { $ } from "./dom.js";
import { drawExamples } from "./examples.js";
import { drawLibrary, refreshLibrary } from "./library.js";
import { drawMap } from "./map.js";
import { drawMeasures } from "./measures.js";
import { addPanel, closeLast, watchPanels } from "./panel.js";
import { drawQuestions } from "./questions.js";
import { drawRead } from "./read.js";
import { currentModel, isBusy, onChange, state } from "./state.js";
import { watchStrands } from "./strands.js";
import { watchToast } from "./toast.js";
import { watchTips } from "./tokens.js";
import { drawModels, drawNotice, drawTune, refresh } from "./tune.js";
import { letGo, watchTyping } from "./typing.js";
import { preload, stop } from "./write.js";

addPanel("models", { title: "Model", side: "dock", draw: drawModels });
addPanel("library", { title: "Trees", side: "left", draw: drawLibrary });
addPanel("questions", { title: "Questions", side: "left", draw: drawQuestions });
addPanel("read", { title: "Read", side: "right", draw: drawRead });
addPanel("measures", { title: "Measures", side: "right", draw: drawMeasures });
addPanel("map", { title: "Map", side: "right", draw: drawMap });
addPanel("tune", { title: "Settings", side: "right", draw: drawTune });

// Escape takes one step back: stop, empty the line, let go of the place, close a panel.
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || $("dialog[open]")) return;
  if (isBusy()) stop();
  else if (document.activeElement.closest?.(".panel")) document.activeElement.blur(), closeLast();
  else letGo() || closeLast();
});
document.addEventListener("saved", refreshLibrary);
addEventListener("pagehide", saveWaiting);

await newChat();
for (const draw of [drawBoard, drawDock, drawNotice, drawExamples]) onChange(draw);
for (const watch of [watchTips, watchToast, watchBoard, watchTyping, watchPanels, watchStrands]) watch();
await Promise.all([refresh(), refreshLibrary()]);
if (currentModel().ready && !state.run) preload();
