// The strands: every way a text could go on, before any of them is written. They flow from the words that are
// typed, and from a prompt while the model reads it.

import { source } from "./board.js";
import { $ } from "./dom.js";
import { onChange } from "./state.js";

const COLOURS = ["#d95fa8", "#56b6c2", "#d9a45b", "#b77fd6", "#7ec8c8", "#8f86b8"];
const [BUNDLES, THREADS] = [9, 7];
const GROW_MS = 1800;
const isCalm = matchMedia("(prefers-reduced-motion: reduce)");

let seed = 7;
const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const strands = Array.from({ length: BUNDLES * THREADS }, (_, index) => {
  const bundle = Math.floor(index / THREADS);
  return {
    to: (bundle + 0.5) / BUNDLES * 2 - 1 + (random() - 0.5) * 0.26, bend: 0.25 + random() * 0.3, sway: 0.3 + random() * 0.7,
    phase: bundle * 1.7 + random() * 1.4, speed: 0.16 + random() * 0.18, width: random() < 0.16 ? 2.6 : 0.7 + random() * 0.9,
    colour: COLOURS[(bundle + (random() < 0.25 ? 1 : 0)) % COLOURS.length], strength: 0.18 + random() * 0.42, late: random() * 0.35,
  };
});

let at = null;
let shown = 0; // how strongly they are drawn, from 0 to 1
let born = 0;
let frame = 0;

function draw(now) {
  const canvas = $("#strands");
  const from = source();
  shown += ((from ? 1 : 0) - shown) * (isCalm.matches ? 1 : 0.07);
  if (from) {
    if (!at || shown < 0.02) (at = { ...from }), (born = now);
    for (const key of ["x", "y"]) at[key] += (from[key] - at[key]) * 0.12;
    at.isWide = from.isWide;
  }
  const context = canvas.getContext("2d");
  const [width, height, dense] = [innerWidth, innerHeight, devicePixelRatio];
  if (canvas.width !== Math.round(width * dense) || canvas.height !== Math.round(height * dense)) (canvas.width = Math.round(width * dense)), (canvas.height = Math.round(height * dense));
  context.setTransform(dense, 0, 0, dense, 0, 0);
  context.clearRect(0, 0, width, height);
  if (shown < 0.01 && !from) return void ((frame = 0), (at = null));
  const reach = at.isWide ? width - at.x + 60 : Math.min(560, width - at.x);
  const spread = at.isWide ? height * 0.62 : 190;
  const time = isCalm.matches ? 0 : now / 1000;
  for (const strand of strands) {
    const age = isCalm.matches ? 1 : Math.min(1, Math.max(0, (now - born) / GROW_MS - strand.late));
    const grown = 1 - (1 - age) ** 3;
    if (!grown) continue;
    const wave = Math.sin(time * strand.speed * 2 + strand.phase) * 34 * strand.sway;
    const [endX, endY] = [at.x + reach, at.y + strand.to * spread + wave];
    context.beginPath();
    context.moveTo(at.x, at.y);
    context.bezierCurveTo(at.x + reach * strand.bend, at.y + wave * 0.5, at.x + reach * (strand.bend + 0.22), endY - wave * 1.6, endX, endY);
    const length = reach * 1.5;
    context.setLineDash([length * grown, length]);
    const fade = context.createLinearGradient(at.x, 0, endX, 0);
    const alpha = (share) => strand.colour + Math.round(255 * share * shown).toString(16).padStart(2, "0");
    fade.addColorStop(0, alpha(strand.strength * 0.25));
    fade.addColorStop(0.18, alpha(strand.strength));
    fade.addColorStop(at.isWide ? 0.75 : 0.5, alpha(strand.strength * 0.7));
    fade.addColorStop(1, alpha(at.isWide ? strand.strength * 0.25 : 0));
    context.strokeStyle = fade;
    context.lineWidth = strand.width;
    context.stroke();
  }
  frame = isCalm.matches ? 0 : requestAnimationFrame(draw);
}

const wake = () => { if (!frame) frame = requestAnimationFrame(draw); };

export function watchStrands() {
  onChange(wake);
  addEventListener("resize", wake);
}
