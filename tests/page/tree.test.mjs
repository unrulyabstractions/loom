import assert from "node:assert/strict";
import { test } from "node:test";
import { atPrompt, leadKey, look, partByModel, path, pointOf, points, samplesAt, systemKey, textOf, twins } from "../../trees/page/tree.js";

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
const names = (all) => all.filter((point) => point.kind === "text").map((point) => point.tokens.map((token) => token.text).join(" "));

test("replies share the tokens they start with, up to where they part", () => {
  const all = points(...chatOf(["his partner smiled .", "his partner cried .", "her partner smiled ."]));
  assert.deepEqual(names(all).sort(), ["cried .", "her partner smiled .", "his partner", "smiled ."]);
  const his = all.find((point) => point.through.length === 2);
  assert.equal(his.below.length, 2);
  assert.equal(his.chance, 0.5);
});

test("a start written by hand is a point of its own, and its replies do not count above it", () => {
  const [chat, readings] = chatOf(["the nurse and|a .", "the nurse and|b .", "the nurse and his|c ."]);
  const all = points(chat, readings);
  const trunk = all.find((point) => textOf(point.tokens) === "thenurseand");
  assert.equal(trunk.through.length, 3);
  assert.deepEqual(samplesAt(trunk).map((reply) => reply.key), ["r0", "r1"]);
  assert.deepEqual(samplesAt(all[0]), []);
  assert.deepEqual(samplesAt(trunk.below.find((point) => point.tokens[0].text === "his")).map((reply) => reply.key), ["r2"]);
});

test("a reply can end where others go on", () => {
  const all = points(...chatOf(["a b", "a b|c ."]));
  assert.deepEqual(names(all), ["a b", "c ."]);
  assert.deepEqual(all.find((point) => point.ends.length && point.below.length).ends.map((reply) => reply.key), ["r0"]);
});

// The replies of the second model get an "m" more in their names.
function twoModels() {
  const [chat, readings] = chatOf(["a river", "a thief"], "one");
  const [other, otherReadings] = chatOf(["a river", "a lake"], "two");
  for (const message of Object.values(other.messages)) if (message.parent) chat.messages[`${message.key}m`] = { ...message, key: `${message.key}m`, made: message.made + 10 };
  for (const [key, reading] of otherReadings) if (key !== "p") readings.set(`${key}m`, reading);
  return [chat, readings];
}

test("an old tree of two models becomes two trees, and nothing is lost", () => {
  const [chat, readings] = twoModels();
  Object.assign(chat.messages.p, { plain: true, at: { x: 5, y: 7 } });
  for (const key of ["p", systemKey("p"), leadKey("p")]) readings.set(key, { measured: "two", tokens: [{ id: key }] });
  assert.ok(partByModel(chat, readings, () => "new"));
  const roots = points(chat, readings).filter((point) => !point.above);
  assert.deepEqual(roots.map((root) => [root.id, root.message.model, root.through.map((reply) => reply.key)]), [["p", "one", ["r0", "r1"]], ["new", "two", ["r0m", "r1m"]]]);
  assert.deepEqual([chat.messages.new.content, chat.messages.new.plain, chat.messages.new.at.x], ["Go", true, 5]);
  // The numbers of the prompt go with the model that read it.
  assert.equal(readings.has("p"), false);
  assert.deepEqual(readings.get(leadKey("new")).tokens, [{ id: leadKey("p") }]);
  assert.equal(partByModel(chat, readings, () => "again"), false);
});

test("the numbers of a prompt stay with a tree of one model", () => {
  const [chat, readings] = chatOf(["a"], "one");
  readings.set("p", { measured: "one", tokens: [] });
  partByModel(chat, readings, () => "new");
  assert.equal(chat.messages.p.model, "one");
  assert.ok(readings.has("p"));
});

test("a place has a twin where another model came to the same words", () => {
  const [chat, readings] = twoModels();
  partByModel(chat, readings, () => "new");
  assert.deepEqual(twins(chat, readings, atPrompt("p")), [atPrompt("new")]);
  assert.deepEqual(twins(chat, readings, { prompt: "p", reply: "r1", depth: 1 }), [{ prompt: "new", reply: "r0m", depth: 1 }]);
  assert.deepEqual(twins(chat, readings, { prompt: "p", reply: "r1", depth: 2 }), []);
  chat.messages.new.content = "Stop";
  assert.deepEqual(twins(chat, readings, atPrompt("p")), []);
});

test("a spot inside a stretch knows its replies and what comes next", () => {
  const [chat, readings] = chatOf(["a b c", "a b d", "x"]);
  const inside = look(chat, readings, { prompt: "p", reply: "r0", depth: 1 });
  assert.equal(inside.through.length, 2);
  assert.deepEqual(inside.branches.map((branch) => branch.token.text), ["b"]);
  assert.equal(look(chat, readings, atPrompt("p")).branches.length, 2);
  const all = points(chat, readings);
  assert.equal(pointOf(all, { prompt: "p", reply: "r1", depth: 1 }), pointOf(all, { prompt: "p", reply: "r0", depth: 2 }));
});

test("the chosen place parts a stretch, and every point keeps its name", () => {
  const [chat, readings] = chatOf(["a b c d", "a b c e"]);
  const whole = points(chat, readings);
  const cut = points(chat, readings, { prompt: "p", reply: "r1", depth: 2 });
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
  const all = points(chat, readings);
  assert.equal(all.at(-1).above.kind, "text");
});
