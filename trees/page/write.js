// Runs the model: reads a conversation, writes replies to it, and puts both into the tree as they come.

import { post, run } from "./api.js";
import { judge } from "./axes.js";
import { addMessage, formOf, hasSameForm, save, saveReading, saveUnfinished } from "./chat.js";
import { bits, changed, isBusy, set, signature, state } from "./state.js";
import { atPrompt, leadKey, messagesUnder, path, systemKey } from "./tree.js";

const SAVE_EVERY_MS = 1500;
const SAVING_SHARE = 0.05; // of the time, at most: long replies are saved less often

// Write replies that go on from a spot. `start` is text to put first. Every reply becomes a message under the prompt.
export function grow(spot, { start = "", replies = state.settings.replies } = {}) {
  const from = spot.reply ? state.readings.get(spot.reply).tokens.slice(0, spot.depth) : [];
  return work(async (running) => {
    const place = spot.depth ? spot : atPrompt(promptFor(spot.prompt));
    keepSaving(running);
    const rows = new Map();
    let seeds = [];
    let given = [];
    // A reply joins the tree with its first token, so that one which was never written does not count.
    const replyOf = (row) => {
      if (rows.has(row)) return rows.get(row);
      const reply = addMessage({ parent: place.prompt, role: "assistant", content: given.map((token) => token.text).join(""), model: signature(), seed: seeds[row], given: given.length, settings: { ...state.settings } });
      state.readings.set(reply.key, { measured: signature(), tokens: given.slice() });
      if (!rows.size) set({ spot: { prompt: place.prompt, reply: given.length ? reply.key : null, depth: given.length } });
      rows.set(row, reply);
      running.keys.add(reply.key);
      return reply;
    };
    for await (const event of ask(place.prompt, { reply: from.map((token) => token.id), start, settings: { ...state.settings, replies } })) {
      if (event.type === "prompt") given = keepReadings(event.tokens, place.prompt);
      else if (event.type === "writing") seeds = event.seeds;
      else if (event.type === "token") {
        const { type, row, ...token } = event;
        const reply = replyOf(row);
        state.readings.get(reply.key).tokens.push(token);
        if (!token.marker) reply.content += token.text;
        changed();
      } else if (event.type === "end") {
        const reply = replyOf(event.row);
        await saveReading(reply.key);
        reply.reason = event.reason;
        running.keys.delete(reply.key);
        save();
      }
    }
    running.hasGrown = rows.size > 0;
  });
}

// Save the replies now and then while they are written, so that a closed page loses little.
async function keepSaving(running) {
  let took = 0;
  while (true) {
    await new Promise((go) => setTimeout(go, Math.max(SAVE_EVERY_MS, took / SAVING_SHARE)));
    if (state.run !== running) return;
    const start = performance.now();
    await saveUnfinished([...running.keys]).catch(() => {}); // the next time may go better, and the end of a reply tells
    took = performance.now() - start;
  }
}

// The prompt that replies go under. In another format or with another system prompt it starts a tree of its own.
function promptFor(key) {
  const prompt = state.chat.messages[key];
  if (hasSameForm(state.chat, key)) return key;
  const same = messagesUnder(state.chat, null, "user").find((other) => other.content === prompt.content && hasSameForm(state.chat, other.key));
  return (same ?? addMessage({ parent: null, role: "user", content: prompt.content })).key;
}

// One tree from a prompt, with the replies started in several ways. An empty start leaves the model free.
export async function growAll(prompt, starts) {
  for (const start of starts) if (!(await grow(atPrompt(prompt), { start }))) return;
  set({ spot: null });
}

// Take the numbers of a prompt with the current model.
export const measure = (prompt) => work(async () => {
  for await (const event of ask(prompt, { reply: [], settings: { ...state.settings, max_tokens: 0, replies: 1 } })) if (event.type === "prompt") keepReadings(event.tokens, prompt);
});

export const preload = () => work(async () => {
  for await (const _ of run({ model: state.model, bits: bits(), messages: [] }));
}, true);

export async function stop() {
  state.run?.stop();
  await post("stop");
}

// Run one thing at a time. The rest of the page can see that something runs, and how far it is.
async function work(act, isLoadOnly = false) {
  if (isBusy()) return false;
  const running = { keys: new Set(), isLoadOnly, phase: "", isStopped: false, stop: () => (running.isStopped = true) };
  set({ run: running, problem: null });
  try {
    await act(running);
  } catch (error) {
    if (state.run === running) state.problem = error.message;
    running.isStopped = true;
    // What was written before the connection broke is kept.
    for (const key of running.keys) (state.chat.messages[key].reason = "stopped"), saveReading(key).catch(() => {});
    if (running.keys.size) save();
  } finally {
    if (state.run === running) set({ run: null });
  }
  // Only the judge on this computer starts by itself. Claude costs money and gets the texts, so it waits for a click.
  if (running.hasGrown && state.judgedBy === "mac") judge();
  return !running.isStopped;
}

async function* ask(prompt, body) {
  const running = state.run;
  const messages = path(state.chat, prompt).map(({ role, content }) => ({ role, content }));
  const { plain, system } = formOf(state.chat, prompt);
  for await (const event of run({ model: state.model, bits: bits(), plain, system: plain ? null : system, messages, ...body })) {
    if (event.type === "loading") running.phase = "Loading";
    else if (event.type === "reading") running.phase = event.total > 512 ? `Reading ${Math.round((100 * event.done) / event.total)}%` : "Reading";
    else {
      if (event.type === "writing") running.phase = "";
      yield event;
      continue;
    }
    changed();
  }
}

// Sort the tokens of a conversation into its messages. The last prompt always gets the new numbers. Those before
// it keep theirs. The tokens that a reply starts with are given back.
function keepReadings(tokens, prompt) {
  const messages = path(state.chat, prompt);
  const parts = new Map();
  for (const { message, ...token } of tokens) parts.set(message, [...(parts.get(message) ?? []), token]);
  const readings = [[systemKey(messages[0].key), parts.get(-1)], ...messages.map((message, index) => [message.key, parts.get(index)])];
  for (const [index, [key, read]] of readings.entries()) {
    if (!read || (index && key !== prompt && state.readings.has(key))) continue;
    state.readings.set(key, { measured: signature(), tokens: read });
    saveReading(key);
  }
  const reply = parts.get(messages.length) ?? [];
  // What the template writes between a prompt and any reply to it.
  state.readings.set(leadKey(prompt), { measured: signature(), tokens: reply.filter((token) => token.marker) });
  saveReading(leadKey(prompt));
  changed();
  return reply.filter((token) => !token.marker).map((token) => ({ ...token, given: true }));
}
