// Runs the model: reads a conversation, writes replies to it, and puts both into the tree as they come.

import { post, run } from "./api.js";
import { judge } from "./axes.js";
import { addMessage, goTo, save, saveReading } from "./chat.js";
import { bits, changed, defaultSystem, isBusy, set, signature, state } from "./state.js";
import { path } from "./tree.js";

// Write replies that go on from a spot. `start` is text to put first. Every reply becomes a message under the prompt.
export function grow(spot, { start = "", replies = state.settings.replies } = {}) {
  const from = spot.reply ? state.readings.get(spot.reply).tokens.slice(0, spot.depth) : [];
  return work(async (running) => {
    const rows = [];
    let given = [];
    for await (const event of ask(spot.prompt, { reply: from.map((token) => token.id), start, settings: { ...state.settings, replies } })) {
      if (event.type === "prompt") given = keepReadings(event.tokens, spot.prompt);
      else if (event.type === "writing") {
        for (const seed of event.seeds) {
          const reply = addMessage({ parent: spot.prompt, role: "assistant", content: given.map((token) => token.text).join(""), model: signature(), seed, given: given.length, settings: { ...state.settings } });
          state.readings.set(reply.key, { measured: signature(), tokens: given.slice() });
          rows.push(reply);
          running.hasGrown = true;
          running.keys.add(reply.key);
        }
        if (state.view === "tree") set({ spot: { prompt: spot.prompt, reply: given.length ? rows[0].key : null, depth: given.length } });
        else goTo(rows[0].key);
      } else if (event.type === "token") {
        const { type, row, ...token } = event;
        state.readings.get(rows[row].key).tokens.push(token);
        if (!token.marker) rows[row].content += token.text;
        changed();
      } else if (event.type === "end") {
        const reply = rows[event.row];
        reply.reason = event.reason;
        running.keys.delete(reply.key);
        await saveReading(reply.key);
        save();
      } else if (event.type === "done") for (const reply of rows) reply.speed = event.speed;
    }
  });
}

// One tree from a prompt, with the replies started in several ways. An empty start leaves the model free.
export async function growAll(prompt, starts) {
  for (const start of starts) {
    if (!(await grow({ prompt, reply: null, depth: 0 }, { start }))) return;
  }
}

// Take the numbers of a prompt, or of a reply that is already there, with the current model.
export async function measure(key) {
  const message = state.chat.messages[key];
  const isReply = message.role === "assistant";
  const tokens = isReply ? state.readings.get(key).tokens : [];
  await work(async () => {
    for await (const event of ask(isReply ? message.parent : key, { reply: tokens.map((token) => token.id), settings: { ...state.settings, max_tokens: 0, replies: 1 } })) {
      if (event.type !== "prompt") continue;
      const read = keepReadings(event.tokens, isReply ? message.parent : key);
      if (!isReply) return;
      const own = read.map((token, index) => ({ ...token, given: tokens[index].given, marker: tokens[index].marker }));
      state.readings.set(key, { measured: signature(), tokens: own });
      await saveReading(key);
    }
  });
}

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
  const system = state.plain ? null : (state.system ?? defaultSystem());
  for await (const event of run({ model: state.model, bits: bits(), plain: state.plain, system, messages, ...body })) {
    if (event.type === "loading") running.phase = "Loading the model";
    else if (event.type === "reading") running.phase = event.total > 512 ? `Reading ${Math.round((100 * event.done) / event.total)}%` : "Reading";
    else if (event.type === "writing") running.phase = "Writing";
    else {
      yield event;
      continue;
    }
    changed();
    if (event.type === "writing") yield event;
  }
}

// Sort the tokens of a conversation into its messages. The last prompt always gets the new numbers. Those before
// it keep theirs. The tokens that a reply starts with are given back.
function keepReadings(tokens, prompt) {
  const messages = path(state.chat, prompt);
  const parts = new Map();
  for (const { message, ...token } of tokens) parts.set(message, [...(parts.get(message) ?? []), token]);
  const readings = [["system", parts.get(-1)], ...messages.map((message, index) => [message.key, parts.get(index)])];
  for (const [key, read] of readings) {
    if (!read || (key !== "system" && key !== prompt && state.readings.has(key))) continue;
    state.readings.set(key, { measured: signature(), tokens: read });
    saveReading(key);
  }
  const reply = parts.get(messages.length) ?? [];
  // What the template writes between a prompt and any reply to it.
  state.readings.set("lead", { measured: signature(), tokens: reply.filter((token) => token.marker) });
  saveReading("lead");
  changed();
  return reply.filter((token) => !token.marker).map((token) => ({ ...token, given: true }));
}
