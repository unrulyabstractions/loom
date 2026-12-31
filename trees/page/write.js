// Runs the model: reads a conversation, writes replies to it, and puts both into the tree as they come.

import { post, run } from "./api.js";
import { judge } from "./axes.js";
import { placeUnder } from "./board.js";
import { addMessage, formOf, save, saveReading, saveUnfinished, staysIn } from "./chat.js";
import { bitsOf, changed, isBusy, modelOf, set, signature, state } from "./state.js";
import { atPrompt, leadKey, messagesUnder, path, systemKey, textOf } from "./tree.js";

const SAVE_EVERY_MS = 1500;
const SAVING_SHARE = 0.05; // of the time, at most: long replies are saved less often

// Write replies that go on from a spot. `start` is text to put first, and `next` a new message to answer. Every reply
// becomes a message under the prompt. Someone may choose another model meanwhile, so a run keeps to that of its tree.
export function grow(spot, { start = "", next = null, replies = state.settings.replies, isHere = staysIn(state.chat, spot) } = {}) {
  return work(async (running) => {
    const from = isHere ? goOn(spot, start, next) : startAnew(spot, start, next);
    const by = (running.by = writerOf(from.prompt));
    const settings = { ...state.settings, replies };
    const place = { prompt: from.prompt };
    keepSaving(running);
    const rows = new Map();
    let seeds = [];
    let given = [];
    // A reply joins the tree with its first token, so that one which was never written does not count.
    const replyOf = (row) => {
      if (rows.has(row)) return rows.get(row);
      const reply = addMessage({ parent: place.prompt, role: "assistant", content: given.map((token) => token.text).join(""), model: by, seed: seeds[row], given: given.length, settings });
      state.readings.set(reply.key, { measured: by, tokens: given.slice() });
      if (!rows.size) set({ spot: { prompt: place.prompt, reply: given.length ? reply.key : null, depth: given.length } });
      rows.set(row, reply);
      running.keys.add(reply.key);
      return reply;
    };
    for await (const event of ask(from, { reply: from.reply, start: from.start, settings })) {
      if (event.type === "prompt") {
        place.prompt = plant(from, event.tokens);
        given = keepReadings(event.tokens, place.prompt);
      } else if (event.type === "writing") seeds = event.seeds;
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

const textsTo = (prompt) => path(state.chat, prompt).map(({ role, content }) => ({ role, content }));

// The model of a tree. An old tree without one gets the model that writes in it first.
function writerOf(prompt) {
  const [root] = path(state.chat, prompt);
  return (root.model ??= signature());
}

// Go on in the same tree. What the model reads: the messages, and the tokens of the reply up to the spot.
function goOn(spot, start = "", next = null) {
  if (next !== null) spot = atPrompt(addMessage({ parent: spot.reply, role: "user", content: next }).key);
  const reply = spot.reply ? state.readings.get(spot.reply).tokens.slice(0, spot.depth).map((token) => token.id) : [];
  if (next !== null) set({ spot });
  return { prompt: spot.prompt, messages: textsTo(spot.prompt), reply, start };
}

// Start the tree of another model, format or system prompt, or go on in the one that is there. It gets the same words
// up to the spot. Its tokens are its own.
function startAnew(spot, start, next) {
  const words = spot.reply ? textOf(state.readings.get(spot.reply).tokens.slice(0, spot.depth)) : "";
  const messages = textsTo(spot.prompt);
  if (next !== null) messages.push({ role: "assistant", content: words }, { role: "user", content: next });
  const [{ content }] = messages;
  const known = messagesUnder(state.chat, null, "user").find((other) => other.content === content && staysIn(state.chat, atPrompt(other.key)));
  const root = known ?? addMessage({ parent: null, role: "user", content, at: placeUnder(spot.prompt) });
  set({ spot: atPrompt(root.key) });
  return { prompt: root.key, messages, reply: [], start: next === null ? words + start : start };
}

// Put the messages after the first one into a new tree, now that their tokens are known. Returns the last prompt.
function plant({ prompt, messages }, tokens) {
  const by = writerOf(prompt);
  const depth = path(state.chat, prompt).length;
  for (const [offset, { role, content }] of messages.slice(depth).entries()) {
    const parent = prompt;
    const known = messagesUnder(state.chat, parent, role).find((message) => message.content === content);
    if (known) {
      prompt = known.key;
      continue;
    }
    const read = tokens.filter((token) => token.message === depth + offset);
    const own = read.filter((token) => !token.marker).map(({ message, ...token }) => ({ ...token, given: true }));
    prompt = addMessage({ parent, role, content, ...(role === "assistant" ? { model: by, given: own.length, reason: "given" } : {}) }).key;
    if (role === "assistant") {
      const lead = read.filter((token) => token.marker).map(({ message, ...token }) => token);
      for (const [key, tokens] of [[prompt, own], [leadKey(parent), lead]]) state.readings.set(key, { measured: by, tokens }), saveReading(key);
    }
  }
  return prompt;
}

// One tree from a prompt, with the replies started in several ways. An empty start leaves the model free.
export async function growAll(prompt, starts) {
  for (const start of starts) if (!(await grow(atPrompt(prompt), { start, isHere: true }))) return;
  set({ spot: null });
}

// Take the numbers of a prompt.
export const measure = (prompt) => work(async () => {
  for await (const event of ask(goOn(atPrompt(prompt)), { reply: [], settings: { ...state.settings, max_tokens: 0, replies: 1 } })) if (event.type === "prompt") keepReadings(event.tokens, prompt);
});

export const preload = () => work(async () => {
  const by = signature();
  for await (const _ of run({ model: modelOf(by).key, bits: bitsOf(by), messages: [] }));
}, true);

export async function stop() {
  state.run?.stop();
  await post("stop");
}

// Run one thing at a time. The rest of the page can see that something runs, and how far it is.
async function work(act, isLoadOnly = false) {
  if (isBusy()) return false;
  const running = { by: signature(), keys: new Set(), isLoadOnly, phase: "", isStopped: false, stop: () => (running.isStopped = true) };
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
  // Only the judge on this computer starts by itself. The others cost money and get the texts, so they wait for a click.
  if (running.hasGrown && state.judge === "mac") judge();
  return !running.isStopped;
}

async function* ask({ prompt, messages }, body) {
  const running = state.run;
  const by = writerOf(prompt);
  const { plain, system } = formOf(state.chat, prompt);
  for await (const event of run({ model: modelOf(by).key, bits: bitsOf(by), plain, system: plain ? null : system, messages, ...body })) {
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
  const by = writerOf(prompt);
  const messages = path(state.chat, prompt);
  const parts = new Map();
  for (const { message, ...token } of tokens) parts.set(message, [...(parts.get(message) ?? []), token]);
  const readings = [[systemKey(messages[0].key), parts.get(-1)], ...messages.map((message, index) => [message.key, parts.get(index)])];
  for (const [index, [key, read]] of readings.entries()) {
    if (!read || (index && key !== prompt && state.readings.has(key))) continue;
    state.readings.set(key, { measured: by, tokens: read });
    saveReading(key);
  }
  const reply = parts.get(messages.length) ?? [];
  // What the template writes between a prompt and any reply to it.
  state.readings.set(leadKey(prompt), { measured: by, tokens: reply.filter((token) => token.marker) });
  saveReading(leadKey(prompt));
  changed();
  return reply.filter((token) => !token.marker).map((token) => ({ ...token, given: true }));
}
