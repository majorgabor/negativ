import type { DecodedImage, Vec3 } from './types';

/**
 * Pull a strided sample of pixels so percentile estimates are cheap even on
 * 24MP+ frames. Returns three sorted Float32Arrays (one per channel).
 */
function sampleChannels(img: DecodedImage, target = 120_000): [Float32Array, Float32Array, Float32Array] {
  const n = img.width * img.height;
  const stride = Math.max(1, Math.floor(n / target));
  const count = Math.ceil(n / stride);
  const r = new Float32Array(count);
  const g = new Float32Array(count);
  const b = new Float32Array(count);
  const px = img.rgba;
  let k = 0;
  for (let i = 0; i < n; i += stride) {
    const d = i * 4;
    r[k] = px[d];
    g[k] = px[d + 1];
    b[k] = px[d + 2];
    k++;
  }
  const ra = r.subarray(0, k);
  const ga = g.subarray(0, k);
  const ba = b.subarray(0, k);
  ra.sort();
  ga.sort();
  ba.sort();
  return [ra, ga, ba];
}

function percentile(sorted: Float32Array, p: number): number {
  if (sorted.length === 0) return 1;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))));
  return sorted[idx];
}

/**
 * Estimate the film-base colour: the unexposed film rebate is the *lightest*
 * part of a colour-negative scan, so a high per-channel percentile lands on the
 * orange mask without being skewed by hot specular pixels.
 */
export function estimateFilmBase(img: DecodedImage): Vec3 {
  const [r, g, b] = sampleChannels(img);
  const p = 99.5;
  return [
    Math.max(percentile(r, p), 1e-4),
    Math.max(percentile(g, p), 1e-4),
    Math.max(percentile(b, p), 1e-4),
  ];
}

/**
 * Given the film base, estimate per-channel density black & white points so
 * each channel uses the full tonal range — this is the auto white balance +
 * exposure that makes a flat conversion look correct (and properly bright).
 *
 * Mirrors the shader: density = -log2(clamp(neg / base, eps, 1)), 0 at the
 * base (scene black) and growing where the film was exposed (scene highlights).
 */
export function estimateLevels(img: DecodedImage, base: Vec3): { black: Vec3; white: Vec3 } {
  const n = img.width * img.height;
  const stride = Math.max(1, Math.floor(n / 120_000));
  const count = Math.ceil(n / stride);
  const dr = new Float32Array(count);
  const dg = new Float32Array(count);
  const db = new Float32Array(count);
  const px = img.rgba;
  const LOG2 = Math.LOG2E;
  let k = 0;
  for (let i = 0; i < n; i += stride) {
    const d = i * 4;
    const tr = Math.min(1, Math.max(1e-4, px[d] / base[0]));
    const tg = Math.min(1, Math.max(1e-4, px[d + 1] / base[1]));
    const tb = Math.min(1, Math.max(1e-4, px[d + 2] / base[2]));
    dr[k] = -Math.log(tr) * LOG2;
    dg[k] = -Math.log(tg) * LOG2;
    db[k] = -Math.log(tb) * LOG2;
    k++;
  }
  const ra = dr.subarray(0, k);
  const ga = dg.subarray(0, k);
  const ba = db.subarray(0, k);
  ra.sort();
  ga.sort();
  ba.sort();

  // Clip the bottom 0.5% to black and stretch the 99.5th percentile to white.
  const bp = 0.5;
  const wp = 99.5;
  const black: Vec3 = [percentile(ra, bp), percentile(ga, bp), percentile(ba, bp)];
  const white: Vec3 = [
    Math.max(percentile(ra, wp), black[0] + 0.1),
    Math.max(percentile(ga, wp), black[1] + 0.1),
    Math.max(percentile(ba, wp), black[2] + 0.1),
  ];
  return { black, white };
}

/**
 * Suggest an exposure (in stops) that lifts the converted image's median tone
 * to a pleasing midtone — but only *upward*, so genuinely bright/high-key
 * scenes are left alone. This fixes the common case where one tiny specular
 * highlight inflates the white point and leaves everything else too dark.
 */
function estimateLift(img: DecodedImage, base: Vec3, black: Vec3, white: Vec3): number {
  const n = img.width * img.height;
  const stride = Math.max(1, Math.floor(n / 60_000));
  const px = img.rgba;
  const LOG2 = Math.LOG2E;
  const lum: number[] = [];
  const span: Vec3 = [
    Math.max(white[0] - black[0], 1e-4),
    Math.max(white[1] - black[1], 1e-4),
    Math.max(white[2] - black[2], 1e-4),
  ];
  for (let i = 0; i < n; i += stride) {
    const d = i * 4;
    const dr = -Math.log(Math.min(1, Math.max(1e-4, px[d] / base[0]))) * LOG2;
    const dg = -Math.log(Math.min(1, Math.max(1e-4, px[d + 1] / base[1]))) * LOG2;
    const db = -Math.log(Math.min(1, Math.max(1e-4, px[d + 2] / base[2]))) * LOG2;
    const r = Math.max(0, (dr - black[0]) / span[0]);
    const g = Math.max(0, (dg - black[1]) / span[1]);
    const b = Math.max(0, (db - black[2]) / span[2]);
    lum.push(0.2126 * r + 0.7152 * g + 0.0722 * b);
  }
  lum.sort((a, b) => a - b);
  const median = lum[Math.floor(lum.length / 2)] ?? 0;
  const target = 0.22; // linear midtone target
  if (median > 1e-3 && median < target) {
    return Math.min(2.5, Math.log2(target / median));
  }
  return 0;
}

/** One-shot automatic conversion estimate: film base, per-channel levels, and
 *  a suggested exposure lift. Pass an explicit `base` from the eyedropper. */
export function estimateAuto(
  img: DecodedImage,
  base: Vec3 = estimateFilmBase(img),
): { filmBase: Vec3; black: Vec3; white: Vec3; exposure: number } {
  const { black, white } = estimateLevels(img, base);
  const exposure = estimateLift(img, base, black, white);
  return { filmBase: base, black, white, exposure };
}

/**
 * Compute the per-channel gain that neutralises the pixel at (x, y) — i.e. makes
 * whatever the user clicked render as neutral grey in the *final* image.
 *
 * This accounts for the rest of the pipeline that runs after the gain stage
 * (the temperature/tint multipliers and the per-channel preset gamma), so the
 * neutral point holds even when a film preset is applied. Green is the reference
 * channel (its gain stays 1), so only red & blue move.
 *
 * Final channel value (ignoring exposure, which is common to all channels):
 *   out_c = (posBase_c * gain_c * tt_c) ^ gamma_c
 * Solving out_r = out_g = out_b with gain_g = 1 gives the gains below.
 */
export function neutralGain(
  img: DecodedImage,
  x: number,
  y: number,
  base: Vec3,
  black: Vec3,
  white: Vec3,
  gamma: Vec3,
  temp: number,
  tint: number,
): Vec3 {
  const c = sampleRegion(img, x, y);
  const LOG2 = Math.LOG2E;
  const posBase = [0, 1, 2].map((k) => {
    const t = Math.min(1, Math.max(1e-4, c[k] / base[k]));
    const dens = -Math.log(t) * LOG2;
    return Math.max(1e-3, (dens - black[k]) / Math.max(white[k] - black[k], 1e-4));
  });
  // Temperature/tint gains, mirroring the shader.
  const tt: Vec3 = [
    1 + 0.6 * temp + 0.25 * tint,
    1 - 0.5 * tint,
    1 - 0.6 * temp + 0.25 * tint,
  ];
  const g: Vec3 = [Math.max(gamma[0], 1e-3), Math.max(gamma[1], 1e-3), Math.max(gamma[2], 1e-3)];
  // Target output = green's output with gain 1.
  const T = Math.pow(Math.max(posBase[1] * tt[1], 1e-4), g[1]);
  const gainFor = (k: number) => Math.pow(T, 1 / g[k]) / Math.max(posBase[k] * tt[k], 1e-4);
  const clamp = (v: number) => Math.min(5, Math.max(0.2, v));
  return [clamp(gainFor(0)), 1, clamp(gainFor(2))];
}

/** Average the linear RGB over a small square around (x, y) in image space. */
export function sampleRegion(img: DecodedImage, x: number, y: number, radius = 4): Vec3 {
  const x0 = Math.max(0, Math.floor(x - radius));
  const x1 = Math.min(img.width - 1, Math.ceil(x + radius));
  const y0 = Math.max(0, Math.floor(y - radius));
  const y1 = Math.min(img.height - 1, Math.ceil(y + radius));
  let r = 0,
    g = 0,
    b = 0,
    c = 0;
  const px = img.rgba;
  for (let yy = y0; yy <= y1; yy++) {
    for (let xx = x0; xx <= x1; xx++) {
      const d = (yy * img.width + xx) * 4;
      r += px[d];
      g += px[d + 1];
      b += px[d + 2];
      c++;
    }
  }
  if (c === 0) return [1, 1, 1];
  return [Math.max(r / c, 1e-4), Math.max(g / c, 1e-4), Math.max(b / c, 1e-4)];
}
