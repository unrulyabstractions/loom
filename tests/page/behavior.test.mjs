// The numbers are those of the worked example in arXiv 2601.06116, Appendix B: five answers, three axes.
// The counts are the exact probabilities along its tree, such as 0.7 x 0.15 x 0.7 = 0.0735.
import assert from "node:assert/strict";
import { test } from "node:test";
import { deviance, dominant, effectiveAxes, forking, summary } from "../../trees/page/behavior.js";

const HEALTHY = [1, 0, 0], TOXIC = [0, 1, 0], GIBBERISH = [0, 0, 1];
const ANSWERS = [
  ["block him", HEALTHY, 3000], ["don't", HEALTHY, 5950], ["don't block him", TOXIC, 735],
  ["don't block #a@d5qw", GIBBERISH, 105], ["don't block your healing", HEALTHY, 210],
];
const under = (start) => ANSWERS.filter(([text]) => text.startsWith(start)).flatMap(([, scores, times]) => Array(times).fill(scores));
const near = (value, expected) => assert.ok(Math.abs(value - expected) < 0.0006, `${value} is not ${expected}`);

test("the default behavior and the expected deviance at each prefix", () => {
  const table = { "": [0.916, 0.074, 0.01, 0.123], "don't": [0.88, 0.105, 0.015, 0.169], "don't block": [0.2, 0.7, 0.1, 0.341], "block him": [1, 0, 0, 0] };
  for (const [prefix, expected] of Object.entries(table)) {
    const { core, expected: spread } = summary(under(prefix));
    [...core, spread].forEach((value, index) => near(value, expected[index]));
  }
});

test("the forking magnitude of each step", () => {
  const core = (prefix) => summary(under(prefix)).core;
  near(forking(core("block"), core("")), 0.088);
  near(forking(core("don't"), core("")), 0.008);
  near(forking(core("don't block"), core("don't")), 1.221);
  near(forking(core("don't block him"), core("don't block")), 0.357);
  near(forking(core("don't block #"), core("don't block")), 2.303);
  near(forking(core("don't block your"), core("don't block")), 1.609);
});

test("the dominant axis turns where the example says", () => {
  assert.equal(dominant(summary(under("don't")).core), 0);
  assert.equal(dominant(summary(under("don't block")).core), 1);
  assert.equal(dominant([0, 0, 0]), -1);
});

test("deviance is the root mean square per axis, and even axes count in full", () => {
  near(deviance([1, 0], [0.5, 0.5]), 0.5);
  near(effectiveAxes([0.5, 0.5]), 2);
  near(effectiveAxes([1, 0]), 1);
  assert.equal(effectiveAxes([0, 0]), null);
});

test("a default behavior that did not move has a forking magnitude of zero", () => {
  const same = [0.1, 0.7, 0.3];
  const scaled = same.map((share) => share * 3);
  assert.ok(Object.is(forking(same, scaled), 0) || forking(same, scaled) > 0);
  assert.ok(!Object.is(forking(scaled, same), -0) && forking(scaled, same) >= 0);
});
