import type { CropState } from './types';

/** Total rotation applied to an image: coarse 90° turns plus fine straighten. */
export function effectiveAngle(crop: CropState): number {
  return crop.angle + (crop.rotate90 || 0) * 90;
}

/** Dimensions of the axis-aligned bounding box of an image rotated by `deg`. */
export function rotatedBBox(w: number, h: number, deg: number): { w: number; h: number } {
  const r = (deg * Math.PI) / 180;
  const c = Math.abs(Math.cos(r));
  const s = Math.abs(Math.sin(r));
  return { w: Math.ceil(w * c + h * s), h: Math.ceil(w * s + h * c) };
}

function downscale(src: CanvasImageSource & { width: number; height: number }, maxLong: number): HTMLCanvasElement {
  const scale = Math.min(1, maxLong / Math.max(src.width, src.height));
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(src.width * scale));
  out.height = Math.max(1, Math.round(src.height * scale));
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src as CanvasImageSource, 0, 0, out.width, out.height);
  return out;
}

/** Rotate `src` by `deg` about its centre onto a canvas sized to the bbox. */
function buildRotated(src: HTMLCanvasElement, deg: number): HTMLCanvasElement {
  const bb = rotatedBBox(src.width, src.height, deg);
  const out = document.createElement('canvas');
  out.width = bb.w;
  out.height = bb.h;
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(bb.w / 2, bb.h / 2);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return out;
}

/**
 * Produce the final presented image: straighten (rotate) then crop.
 *
 * The crop rectangle is expressed in fractions of the *rotated* bounding box,
 * so the same numbers drive the interactive editor and the export.
 *
 * `maxLong` caps the long edge (use a small value for fast previews, Infinity
 * for full-resolution export). For previews we downscale before rotating so we
 * never allocate a full-resolution rotated canvas on every slider tick.
 */
export function composite(src: HTMLCanvasElement, crop: CropState, maxLong = Infinity): HTMLCanvasElement {
  let work = src;
  if (Number.isFinite(maxLong) && Math.max(src.width, src.height) > maxLong) {
    // Headroom (×1.5) keeps the rotated crop reasonably sharp.
    work = downscale(src, maxLong * 1.5);
  }

  const ang = effectiveAngle(crop);
  const base = ang !== 0 ? buildRotated(work, ang) : work;

  let sx = 0,
    sy = 0,
    sw = base.width,
    sh = base.height;
  if (crop.enabled) {
    sx = Math.round(crop.x * base.width);
    sy = Math.round(crop.y * base.height);
    sw = Math.max(1, Math.round(crop.w * base.width));
    sh = Math.max(1, Math.round(crop.h * base.height));
  }

  const scale = Math.min(1, maxLong / Math.max(sw, sh));
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(sw * scale));
  out.height = Math.max(1, Math.round(sh * scale));
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(base, sx, sy, sw, sh, 0, 0, out.width, out.height);
  return out;
}

export async function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: 'image/jpeg' | 'image/png',
  quality = 0.95,
): Promise<Blob> {
  return await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Encoding failed'))), type, quality);
  });
}
