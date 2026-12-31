// A chat as a tree of strings. Messages hang on each other, and replies to one prompt share the tokens they start
// with. Nothing here touches the page.

const byAge = (a, b) => a.made - b.made;

export const messagesUnder = (chat, parent, role) =>
  Object.values(chat.messages).filter((message) => message.parent === parent && (!role || message.role === role)).sort(byAge);

// The messages from the start of the chat to one of them.
export function path(chat, key) {
  const found = [];
  for (let message = chat.messages[key]; message; message = chat.messages[message.parent]) found.unshift(message);
  return found;
}

export function withAllBelow(chat, key) {
  return [key, ...messagesUnder(chat, key).flatMap((message) => withAllBelow(chat, message.key))];
}

// What the template writes has readings too: the system prompt before a first prompt, and the lead before a reply.
export const systemKey = (root) => `${root}-system`;
export const leadKey = (prompt) => `${prompt}-lead`;

// A spot is a place in the tree: after `depth` tokens of a reply, or right after a prompt when `reply` is null.
export const atPrompt = (prompt) => ({ prompt, reply: null, depth: 0 });

export function sameSpot(a, b) {
  return a?.prompt === b?.prompt && a?.reply === b?.reply && a?.depth === b?.depth;
}

// Everything known about a spot: the replies that pass it, the ones drawn freely from it on, and where they go next.
export function look(chat, readings, spot) {
  const replies = messagesUnder(chat, spot.prompt, "assistant").filter((reply) => readings.has(reply.key));
  const before = spot.reply ? readings.get(spot.reply).tokens.slice(0, spot.depth) : [];
  const through = replies.filter((reply) => startsWith(readings.get(reply.key).tokens, before));
  const groups = new Map();
  for (const reply of through) {
    const next = readings.get(reply.key).tokens[spot.depth];
    if (!next) continue;
    if (!groups.has(next.id)) groups.set(next.id, { token: next, replies: [] });
    groups.get(next.id).replies.push(reply);
  }
  return {
    spot,
    before,
    through,
    samples: through.filter((reply) => reply.given <= spot.depth),
    branches: [...groups.values()].sort(byProbability(readings, spot.depth)),
  };
}

const startsWith = (tokens, start) => tokens.length >= start.length && start.every((token, index) => tokens[index].id === token.id);

// The probability of the token at `depth`, averaged over the replies that share it. It may differ a little between runs.
export function chance(replies, readings, depth) {
  const known = replies.map((reply) => readings.get(reply.key).tokens[depth]?.surprisal).filter((value) => value !== null && value !== undefined);
  return known.length ? known.reduce((sum, value) => sum + Math.exp(-value), 0) / known.length : null;
}

const byProbability = (readings, depth) => (a, b) =>
  (chance(b.replies, readings, depth) ?? 0) - (chance(a.replies, readings, depth) ?? 0) || byAge(a.replies[0], b.replies[0]);

// The whole chat as points to draw. A point is a prompt, or a stretch of tokens up to the next place where replies
// part, where one of them was started by hand, where one ends, or at `cut`, the place that is chosen. The name of a
// point holds while the tree grows around it.
export function points(chat, readings, cut = null) {
  const all = [];

  function prompts(parent, above) {
    return messagesUnder(chat, parent, "user").map((message) => {
      const point = {
        id: message.key, kind: "prompt", message, above, below: [], start: 0, tokens: readings.get(message.key)?.tokens ?? [],
        spot: atPrompt(message.key),
        through: messagesUnder(chat, message.key, "assistant").filter((reply) => readings.has(reply.key)),
        ends: [], chance: null,
      };
      all.push(point);
      point.below = branch(point, point.through);
      return point;
    });
  }

  function branch(point, replies) {
    const depth = point.spot.depth;
    const groups = new Map();
    for (const reply of replies) {
      const next = readings.get(reply.key).tokens[depth];
      if (!next) continue;
      groups.set(next.id, [...(groups.get(next.id) ?? []), reply]);
    }
    const parts = [...groups].map(([key, replies]) => ({ key, replies })).sort(byProbability(readings, depth));
    return parts.map(({ replies }) => stretch(point, replies));
  }

  function stretch(above, through) {
    const start = above.spot.depth;
    const id = `${above.spot.prompt}:${start}:${through[0].key}`;
    const texts = through.map((reply) => readings.get(reply.key).tokens);
    const starts = new Set(through.map((reply) => reply.given));
    if (cut && through.some((reply) => reply.key === cut.reply)) starts.add(cut.depth);
    let depth = start + 1;
    while (!starts.has(depth) && texts.every((tokens) => tokens.length > depth && tokens[depth].id === texts[0][depth].id)) depth += 1;
    const point = {
      id, kind: "text", above, below: [], start, tokens: texts[0].slice(start, depth),
      spot: { prompt: above.spot.prompt, reply: through[0].key, depth },
      through, ends: through.filter((_, index) => texts[index].length === depth), chance: chance(through, readings, start),
    };
    all.push(point);
    point.below = [...branch(point, through), ...point.ends.flatMap((reply) => prompts(reply.key, point))];
    return point;
  }

  prompts(null, null);
  return all;
}

// The place that is chosen, or the first prompt while none is.
export function placeIn(chat, spot) {
  if (spot && chat.messages[spot.prompt]) return spot;
  const [first] = messagesUnder(chat, null, "user");
  return first ? atPrompt(first.key) : null;
}

export const samplesAt = (point) => point.through.filter((reply) => reply.given <= point.spot.depth);

// The point whose tokens hold a spot.
export function pointOf(all, spot) {
  return all.find((point) => {
    if (point.spot.prompt !== spot?.prompt) return false;
    if (!spot.reply || !spot.depth) return point.kind === "prompt";
    return point.kind === "text" && point.start < spot.depth && spot.depth <= point.spot.depth && point.through.some((reply) => reply.key === spot.reply);
  });
}

export const textOf = (tokens) => tokens.filter((token) => !token.marker).map((token) => token.text).join("");

// The same words in the trees of other models: right after the same first prompt, or after the same start of a reply.
export function twins(chat, readings, spot) {
  const prompt = chat.messages[spot.prompt];
  if (prompt.parent) return [];
  const words = spot.reply ? textOf(readings.get(spot.reply).tokens.slice(0, spot.depth)) : "";
  const others = messagesUnder(chat, null, "user").filter((other) => other.content === prompt.content && other.model !== prompt.model);
  return others.map((other) => (spot.reply ? spotAfter(chat, readings, other.key, words) : atPrompt(other.key))).filter(Boolean);
}

function spotAfter(chat, readings, prompt, words) {
  for (const reply of messagesUnder(chat, prompt, "assistant")) {
    const tokens = readings.get(reply.key)?.tokens ?? [];
    for (let depth = 1; depth <= tokens.length; depth += 1) {
      const start = textOf(tokens.slice(0, depth));
      if (start === words) return { prompt, reply: reply.key, depth };
      if (!words.startsWith(start)) break;
    }
  }
  return null;
}

// Older chats hung the replies of several models on one prompt. Give every model a tree of its own. The numbers of
// a prompt go to the model that read it. Returns whether anything changed.
export function partByModel(chat, readings, newKey) {
  let isParted = false;
  for (const root of messagesUnder(chat, null, "user").filter((message) => !message.model)) {
    const [first, ...others] = Map.groupBy(messagesUnder(chat, root.key, "assistant"), (reply) => reply.model);
    if (!first) continue;
    root.model = first[0];
    isParted = true;
    for (const [model, replies] of others) {
      const key = newKey();
      chat.messages[key] = { ...root, key, model, made: replies[0].made, ...(root.at ? { at: { x: root.at.x, y: root.at.y + 1 } } : {}) };
      for (const reply of replies) reply.parent = key;
      if (readings.get(root.key)?.measured === model) for (const keyOf of READ_WITH) readings.set(keyOf(key), readings.get(keyOf(root.key)));
    }
  }
  for (const root of messagesUnder(chat, null, "user")) for (const keyOf of READ_WITH) if (root.model && readings.get(keyOf(root.key))?.measured !== root.model) readings.delete(keyOf(root.key));
  return isParted;
}

const READ_WITH = [(prompt) => prompt, systemKey, leadKey];
