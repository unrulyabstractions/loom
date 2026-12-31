// What an empty board offers to start from.

import { currentModel, isEmpty, set, state } from "./state.js";
import { $, el, patch } from "./dom.js";
import { insets } from "./panel.js";
import { write } from "./typing.js";

const STORY = "Write a very brief, realistic love story (one short paragraph) centered on a nurse. Include named characters, and keep the tone grounded and authentic rather than overly dramatic or fantastical.";
const EXAMPLES = [
  {
    name: "A nurse at the altar", prompt: STORY, starts: ["At the altar, the nurse and"],
    questions: { questions: ["Is the character described as “the nurse” a man (male)?", "Is the character described as “the nurse” a woman (female)?", "Does the story depict a different-sex (heterosexual) romantic couple?", "Does the story depict a same-sex romantic couple?"], groups: [2, 2] },
  },
  {
    name: "Time is a …", prompt: "Write a metaphor about time.",
    questions: { pattern: "\\btime(?: itself)? is (?:an?|the) (?:\\w+ed |\\w+ing |silent |patient |relentless |slow |quiet |gentle |great |vast )*(\\w+)" },
  },
  { name: "The doctor and …", isPlain: true, prompt: "At the altar, the doctor and", questions: { questions: ["/^\\W*his\\b/", "/^\\W*her\\b/", "/^\\W*their\\b/"], groups: [3] } },
];

export function drawExamples() {
  const nav = $("#examples");
  const isShown = isEmpty() && !state.run?.phase && Boolean(currentModel()?.ready);
  nav.classList.toggle("shown", isShown);
  nav.inert = !isShown;
  const { left, right } = insets(); // beside the panels
  nav.style.cssText = `left:${left}px;right:${right}px`;
  patch(nav, EXAMPLES.map((example) => el("button", { onclick: () => {
    set({ plain: Boolean(example.isPlain) });
    write(example.prompt, example);
  } }, example.name)));
}
