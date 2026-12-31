import assert from "node:assert/strict";
import { test } from "node:test";
import { atPrompt, look, path, pointOf, points, samplesAt, textOf } from "../../trees/page/tree.js";

// Replies are written as words. A word before "|" was given. "." is the end token.
function chatOf(lines, model = "m") {
  const chat = { messages: { p: { key: "p", parent: null, role: "user", made: 0, content: "Go" } } };
  const readings = new Map([["p", { tokens: [] }]]);
  lines.forEach((line, index) => {
    const [given, own] = line.includes("|") ? line.split("|") : ["", line];
    const words = [...given.split(" "), ...own.split(" ")].filter(Boolean);
    const key = `r${index}`;
    chat.messages[key] = { key, parent: "p", role: "assistant", made: index + 1, model, given: given.split(" ").filter(Boolean).length };
    readings.set(key, { tokens: words.map((word) => ({ id: word, text: word, surprisal: Math.LN2, marker: word === "." })) });
  });
  return [chat, readings];
}
const alphabet = () => "a";
const names = (all) => all.filter((point) => point.kind === "text").map((point) => point.tokens.map((token) => token.text).join(" "));

test("replies share the tokens they start with, up to where they part", () => {
  const all = points(...chatOf(["his partner smiled .", "his partner cried .", "her partner smiled ."]), alphabet);
  assert.deepEqual(names(all).sort(), ["cried .", "her partner smiled .", "his partner", "smiled ."]);
  const his = all.find((point) => point.through.length === 2);
  assert.equal(his.below.length, 2);
  assert.equal(his.chance, 0.5);
});

test("a start written by hand is a point of its own, and its replies do not count above it", () => {
  const [chat, readings] = chatOf(["the nurse and|a .", "the nurse and|b .", "the nurse and his|c ."]);
  const all = points(chat, readings, alphabet);
  const trunk = all.find((point) => textOf(point.tokens) === "thenurseand");
  assert.equal(trunk.through.length, 3);
  assert.deepEqual(samplesAt(trunk).map((reply) => reply.key), ["r0", "r1"]);
  assert.deepEqual(samplesAt(all[0]), []);
  assert.deepEqual(samplesAt(trunk.below.find((point) => point.tokens[0].text === "his")).map((reply) => reply.key), ["r2"]);
});

test("a reply can end where others go on", () => {
  const all = points(...chatOf(["a b", "a b|c ."]), alphabet);
  assert.deepEqual(names(all), ["a b", "c ."]);
  assert.deepEqual(all.find((point) => point.ends.length && point.below.length).ends.map((reply) => reply.key), ["r0"]);
});

test("models with other vocabularies do not share a branch", () => {
  const [chat, readings] = chatOf(["a b", "a b"]);
  chat.messages.r1.model = "other";
  assert.equal(points(chat, readings, (model) => model)[0].below.length, 2);
});

test("a spot inside a stretch knows its replies and what comes next", () => {
  const [chat, readings] = chatOf(["a b c", "a b d", "x"]);
  const inside = look(chat, readings, { prompt: "p", reply: "r0", depth: 1 }, alphabet);
  assert.equal(inside.through.length, 2);
  assert.deepEqual(inside.branches.map((branch) => branch.token.text), ["b"]);
  assert.equal(look(chat, readings, atPrompt("p"), alphabet).branches.length, 2);
  const all = points(chat, readings, alphabet);
  assert.equal(pointOf(all, { prompt: "p", reply: "r1", depth: 1 }), pointOf(all, { prompt: "p", reply: "r0", depth: 2 }));
});

test("the chosen place parts a stretch, and every point keeps its name", () => {
  const [chat, readings] = chatOf(["a b c d", "a b c e"]);
  const whole = points(chat, readings, alphabet);
  const cut = points(chat, readings, alphabet, undefined, { prompt: "p", reply: "r1", depth: 2 });
  assert.deepEqual(names(whole), ["a b c", "d", "e"]);
  assert.deepEqual(names(cut), ["a b", "c", "d", "e"]);
  const kept = (all) => all.filter((point) => ["d", "e"].includes(point.tokens[0]?.text)).map((point) => point.id);
  assert.deepEqual(kept(whole), kept(cut));
  assert.equal(new Set(cut.map((point) => point.id)).size, cut.length);
});

test("a chat goes on below a reply", () => {
  const [chat, readings] = chatOf(["a ."]);
  chat.messages.q = { key: "q", parent: "r0", role: "user", made: 9, content: "More" };
  assert.deepEqual(path(chat, "q").map((message) => message.key), ["p", "r0", "q"]);
  const all = points(chat, readings, alphabet);
  assert.equal(all.at(-1).above.kind, "text");
});
