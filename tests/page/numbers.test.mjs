import assert from "node:assert/strict";
import { test } from "node:test";
import { candidateName, isPlainText } from "../../trees/page/numbers.js";

// A candidate is [id, text or bytes, whether it is text, log probability].
test("a part of a letter is named by its bytes, and a special token by its name", () => {
  assert.equal(candidateName([1, "f0 9f 98", false, -1]), "⟨f0 9f 98⟩");
  assert.equal(candidateName([2, "<|endoftext|>", false, -1]), "<|endoftext|>");
  assert.equal(candidateName([3, "</s>", false, -1]), "</s>");
  assert.equal(candidateName([4, " be", true, -1]), "·be");
  assert.equal(candidateName([5, "be", true, -1]), "be");
});

test("only text can be grown from", () => {
  assert.ok(isPlainText([4, " <b>", true, -1]));
  assert.ok(!isPlainText([1, "f0", false, -1]));
  assert.ok(!isPlainText([2, "<|endoftext|>", true, -1]), "in trees that were saved before special tokens were marked");
});
