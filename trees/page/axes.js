// The questions asked about every reply, and their answers. A question between slashes is a pattern, which is
// looked for in the text. A judge answers all others.

import { stream } from "./api.js";
import { formOf, save, saveNow } from "./chat.js";
import { changed, state } from "./state.js";
import { defaultOf } from "./behavior.js";

const COLOURS = 6; // and the most questions
const PATTERN = /^\/(.+)\/([a-z]*)$/;

export const questionsOf = () => state.chat?.questions ?? [];
export const axisColour = (axis) => `var(--axis-${(axis % COLOURS) + 1})`;
export const axisInk = (axis) => `var(--axis-ink-${(axis % COLOURS) + 1})`; // dark enough for words

// Questions as they are typed: one per line, with an empty line between groups. Within a group they exclude each
// other, such as "a man?" and "a woman?", so that their scores can be read as shares.
export function setQuestions(text) {
  const groups = partsOf(text).map((block) => block.split("\n").map((line) => line.trim()).filter(Boolean));
  const seen = new Set();
  let room = COLOURS;
  const kept = groups.map((group) => { const own = group.filter((line) => !seen.has(line) && seen.add(line)).slice(0, room); room -= own.length; return own; }).filter((group) => group.length);
  Object.assign(state.chat, { questions: kept.flat(), groups: kept.map((group) => group.length) });
  localStorage.setItem("questions", JSON.stringify({ questions: state.chat.questions, groups: state.chat.groups }));
  save();
}

// The groups of a text, each as one text.
export const partsOf = (text) => text.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);

// The questions of each group, by their number.
export function groupsOf() {
  let next = 0;
  return (state.chat.groups ?? []).map((length) => Array.from({ length }, () => next++));
}

// A question as short as its group allows: what all of a group start with says nothing about which is which.
export function labelOf(axis) {
  const group = groupsOf().find((one) => one.includes(axis)) ?? [axis];
  const words = group.map((one) => questionsOf()[one].split(" "));
  const own = questionsOf()[axis];
  if (group.length < 2 || PATTERN.test(own)) return own;
  let shared = 0;
  while (words.every((one) => one.length > shared + 1 && one[shared] === words[0][shared])) shared += 1;
  return shared > 2 ? `… ${own.split(" ").slice(shared).join(" ")}` : own;
}

export const questionsText = () => groupsOf().map((group) => group.map((axis) => questionsOf()[axis]).join("\n")).join("\n\n");

export function isBroken(question) {
  const match = PATTERN.exec(question);
  try {
    return Boolean(match) && !new RegExp(match[1], match[2]);
  } catch {
    return true;
  }
}

function scoreOf(reply, question) {
  const match = PATTERN.exec(question);
  if (match) return isBroken(question) ? null : Number(new RegExp(match[1], match[2].includes("i") ? match[2] : `${match[2]}i`).test(reply.content));
  // Answers belong to the judge that gave them, and to the text they were given for.
  const answer = reply.scores?.[state.judge]?.[question];
  return answer && answer.length === reply.content.length ? answer.score : null;
}

export function scoresOf(reply) {
  const scores = questionsOf().map((question) => scoreOf(reply, question));
  return scores.length && scores.every((score) => score !== null) ? scores : null;
}

// The scores of every reply, or null while one is missing.
export function rowsOf(replies) {
  const rows = replies.map(scoresOf);
  return rows.length && rows.every(Boolean) ? rows : null;
}

export function coreOf(replies) {
  const rows = rowsOf(replies);
  return rows && defaultOf(rows);
}

export const unjudged = () => (state.chat && questionsOf().length ? Object.values(state.chat.messages).filter((message) => message.role === "assistant" && message.reason && message.content.trim() && !scoresOf(message) && !questionsOf().some(isBroken)) : []);

// In plain text, a reply goes on from its prompt, so a judge reads both.
const whole = (chat, reply) => (formOf(chat, reply.parent).plain ? chat.messages[reply.parent].content : "") + reply.content;

let judging = null; // { done, all }
export const judgingNow = () => judging;

export const judgeOf = () => state.judges.find((one) => one.key === state.judge);

// About what a judge takes for these replies, in dollars. Most of it is what it thinks and quotes for each question.
export function costOfJudging({ input, output, tokens }, replies) {
  const letters = replies.reduce((sum, reply) => sum + reply.content.length, 0);
  const asked = questionsOf().filter((question) => !PATTERN.test(question)).length;
  return (letters / 3 + 600 * replies.length) * input + tokens * asked * replies.length * output;
}

export async function judge() {
  const { chat, judge: by } = state;
  const replies = unjudged();
  const questions = questionsOf().filter((question) => !PATTERN.test(question));
  if (judging || !replies.length) return;
  judging = { done: 0, all: replies.length };
  changed();
  try {
    for await (const event of stream("judge", { by, texts: replies.map((reply) => whole(chat, reply)), questions })) {
      if (event.type !== "scores") continue;
      const reply = replies[event.text];
      const answers = questions.map((question, index) => [question, { score: event.scores[index], length: reply.content.length }]);
      reply.scores = { ...reply.scores, [by]: { ...reply.scores?.[by], ...Object.fromEntries(answers) } };
      judging.done = event.text + 1;
      changed();
    }
  } catch (error) {
    state.problem = error.message;
  } finally {
    judging = null;
    if (state.chat === chat) save();
    else saveNow(chat); // another tree was opened meanwhile
  }
}
