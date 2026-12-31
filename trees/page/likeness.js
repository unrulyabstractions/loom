// How alike sets of replies are, as the server computes it. Answers are kept, and asked for once per set.

import { post } from "./api.js";
import { changed, state } from "./state.js";
import { textOf } from "./tree.js";

export const MEASURES = {
  similarity: { name: "Mean cosine similarity", help: "How close the replies are in meaning: the mean cosine over all pairs, with text-embedding-3-small. The paper's main measure." },
  self_bleu: { name: "Self-BLEU", help: "How much each reply repeats the phrases of the others: BLEU-4 of each against the rest, then the mean." },
  repeated_1: { name: "1 − distinct-1", help: "The share of all words, over the replies together, that repeat an earlier one." },
  repeated_2: { name: "1 − distinct-2", help: "The same for pairs of neighboring words." },
  dominant_share: { name: "Dominant idea", help: "The share of replies with the most frequent match of the pattern." },
  dominant_similarity: { name: "Cosine within it", help: "The mean cosine similarity among the replies that share the dominant idea." },
};

const known = new Map();
let wanted = new Map();
let asking = false;
export let spent = 0;

// The texts of replies: whole, or only what comes after a spot, which leaves out what they share by construction.
export function textsOf(replies, depth) {
  const texts = replies.map((reply) => (state.wholeReplies || !depth ? reply.content : textOf(state.readings.get(reply.key).tokens.slice(depth))));
  return texts.filter((text) => text.trim());
}

const keyOf = (texts) => JSON.stringify([state.chat.pattern, texts]);

// The measures of some replies at a spot, or null until the server has answered.
export function likenessOf(spot, replies) {
  if (replies.some((reply) => state.run?.keys.has(reply.key))) return null;
  const texts = textsOf(replies, spot?.depth);
  if (texts.length < 2) return null;
  const key = keyOf(texts);
  if (!known.has(key)) {
    wanted.set(key, texts);
    fetchWanted();
  }
  return known.get(key) ?? null;
}

async function fetchWanted() {
  if (asking) return;
  asking = true;
  await Promise.resolve(); // let the page ask for all it needs first
  while (wanted.size) {
    const asked = [...wanted];
    wanted = new Map();
    try {
      await measure(asked, false);
    } catch (error) {
      for (const [key] of asked) known.set(key, { problem: error.message });
    }
    changed();
  }
  asking = false;
}

async function measure(asked, embed) {
  const answer = await post("diversity", { groups: asked.map(([, texts]) => texts), pattern: state.chat.pattern, embed });
  asked.forEach(([key], index) => known.set(key, answer.groups[index]));
  spent = answer.spent;
}

// Embed the texts of these sets, which sends them to OpenAI, and take all measures again.
export async function compareMeanings(sets) {
  const asked = sets.map((texts) => [keyOf(texts), texts]).filter(([, texts]) => texts.length > 1);
  await measure(asked, true);
  for (const [key, found] of known) if (found.similarity === null && !asked.some(([one]) => one === key)) known.delete(key);
  changed();
}
