// The measures of "The Homogenization Problem in LLMs" (arXiv 2601.06116), over the scores of replies on behavior
// axes. Every row holds one reply's scores, each from 0 to 1.

// The default behavior: the mean score on each axis.
export const defaultOf = (rows) => rows[0].map((_, axis) => mean(rows.map((row) => row[axis])));

export const orientation = (scores, reference) => scores.map((score, axis) => score - reference[axis]);

export const size = (vector) => Math.sqrt(mean(vector.map((value) => value * value)));

export const deviance = (scores, reference) => size(orientation(scores, reference));

// The effective number of operating axes: exp of the entropy of the behavior profile.
export function effectiveAxes(core) {
  const shares = profile(core);
  return shares && Math.exp(-shares.reduce((sum, share) => sum + (share ? share * Math.log(share) : 0), 0));
}

// How far one token moved the default behavior: the relative entropy of the new profile under the old one.
export function forking(after, before) {
  const [now, then] = [profile(after), profile(before)];
  if (!now || !then) return null;
  const moved = now.reduce((sum, share, axis) => sum + (share ? share * Math.log(share / then[axis]) : 0), 0);
  return Math.max(0, moved); // rounding can leave it just below
}

export function summary(rows) {
  const core = defaultOf(rows);
  const deviances = rows.map((row) => deviance(row, core));
  const expected = mean(deviances);
  return { core, expected, variance: mean(deviances.map((value) => (value - expected) ** 2)) };
}

// The axis with the largest score, or -1 when nothing scores.
export function dominant(core) {
  const largest = Math.max(...core);
  return largest > 0 ? core.indexOf(largest) : -1;
}

function profile(core) {
  const total = core.reduce((sum, score) => sum + score, 0);
  return total > 0 ? core.map((score) => score / total) : null;
}

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
