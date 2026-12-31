// What the token readings add up to, and how they are written. The server gives nats.

export const UNITS = { nats: 1, bits: 1 / Math.LN2 };
export const DARKEST = 8; // nats, where the colour of a token stops getting stronger

// The tokens that count towards an average: no markers, no first token, and for a reply only what the
// model wrote itself, unless a person wrote all of it.
export function counted(reading) {
  const measured = reading.tokens.filter((token) => token.surprisal !== null && !token.marker);
  const own = measured.filter((token) => !token.given);
  return own.length ? own : measured;
}

export function totals(reading) {
  const tokens = counted(reading);
  if (!tokens.length) return null;
  const mean = (key) => tokens.reduce((sum, token) => sum + token[key], 0) / tokens.length;
  const crossEntropy = mean("surprisal");
  return { count: tokens.length, crossEntropy, perplexity: Math.exp(crossEntropy), entropy: mean("entropy") };
}

export const decimal = (value, unit = "nats") => (value * UNITS[unit]).toFixed(2);

export function perplexity(value) {
  if (value < 100) return value.toFixed(2);
  if (value < 100_000) return Math.round(value).toLocaleString("en");
  return value.toExponential(1);
}

export function percent(share) {
  if (share >= 0.9995 && share < 1) return ">99.9%";
  if (share >= 0.001) return `${(share * 100).toFixed(1)}%`;
  if (share >= 0.0001) return `${(share * 100).toFixed(2)}%`;
  return share ? "<0.01%" : "0%";
}

// Spaces and line ends as signs, so that they can be seen.
export const visible = (text) => text.replaceAll(" ", "·").replaceAll("\n", "↵").replaceAll("\t", "⇥").replaceAll("\r", "␍");

export const name = (token) => (token.bytes ? `⟨${token.bytes}⟩` : visible(token.text));

// A token that could have come next is [id, text or bytes, whether it is text, log probability].
const isBytes = ([, text, isText]) => !isText && /^[0-9a-f]{2}( [0-9a-f]{2})*$/.test(text);
export const isPlainText = ([, text, isText]) => isText && !/^<\|.+\|>$/.test(text);
export const candidateName = (candidate) => (isBytes(candidate) ? `⟨${candidate[1]}⟩` : visible(candidate[1]));

// Rows of { label, reading }, as a table with one line per token.
export function csv(parts) {
  const quote = (value) => (/[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
  const rows = parts.flatMap(({ label, reading }) => reading.tokens.map((token, index) => [
    label, index, token.id, token.bytes ? "" : token.text, token.bytes ?? "",
    token.marker ? "template" : token.given ? "given" : "text",
    token.surprisal ?? "", token.entropy ?? "", token.rank ?? "",
    token.surprisal === null ? "" : Math.exp(-token.surprisal), reading.measured,
  ]));
  const header = ["part", "index", "token_id", "text", "bytes", "kind", "surprisal_nats", "entropy_nats", "rank", "probability", "measured_by"];
  return [header, ...rows].map((row) => row.map((value) => quote(String(value))).join(",")).join("\r\n");
}
