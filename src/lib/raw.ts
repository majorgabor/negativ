import LibRaw from 'libraw-wasm';
import type { DecodedImage } from './types';

/**
 * Decode a RAW file (CR2/CR3/NEF/ARW/DNG/RAF/...) into linear RGBA.
 *
 * We ask LibRaw for 16-bit, sRGB-primary, *linear* output (gamma 1.0) with no
 * auto-brightness, because the negative→positive maths wants scene-linear data.
 * Camera white balance is applied as a sensible starting point; the film-base
 * division in the shader re-neutralises colour afterwards.
 */
/** LibRaw spawns a Web Worker per instance and never auto-terminates; kill it
 *  once we've copied the data back, or workers pile up across many images. */
function terminate(raw: LibRaw) {
  try {
    (raw as unknown as { worker?: Worker }).worker?.terminate();
  } catch {
    /* ignore */
  }
}

export async function decodeRaw(buffer: ArrayBuffer): Promise<DecodedImage> {
  const raw = new LibRaw();
  try {
    await raw.open(new Uint8Array(buffer.slice(0)), {
      outputBps: 16,
      outputColor: 1, // sRGB primaries
      gamm: [1, 1], // linear
      noAutoBright: true,
      useCameraWb: true,
      userQual: 3, // AHD demosaic
      halfSize: false,
    });

    const meta = (await raw.metadata(false).catch(() => ({}))) as Record<string, unknown>;
    const img = await raw.imageData();
    if (!img) throw new Error('LibRaw returned no image data');

    const { width, height, colors, bits, data } = img;
    const n = width * height;
    const rgba = new Float32Array(n * 4);
    const maxVal = bits > 8 ? 65535 : 255;
    const inv = 1 / maxVal;

    for (let i = 0; i < n; i++) {
      const s = i * colors;
      const d = i * 4;
      rgba[d] = data[s] * inv;
      rgba[d + 1] = (colors > 1 ? data[s + 1] : data[s]) * inv;
      rgba[d + 2] = (colors > 2 ? data[s + 2] : data[s]) * inv;
      rgba[d + 3] = 1;
    }

    return { width, height, rgba, meta };
  } finally {
    terminate(raw);
  }
}

/**
 * Extract a small preview for the gallery from the RAW's embedded thumbnail
 * (fast — no demosaicing). Returns an object URL, or null if unavailable.
 * Note: the embedded thumbnail is the *negative*, so we don't invert it here;
 * it's just an at-a-glance reference in the strip.
 */
export async function extractThumbnail(buffer: ArrayBuffer): Promise<string | null> {
  const raw = new LibRaw();
  try {
    await raw.open(new Uint8Array(buffer.slice(0)), { halfSize: true });
    const thumb = await raw.thumbnailData();
    if (!thumb || !thumb.data?.length) return null;
    if (thumb.format === 'jpeg') {
      const blob = new Blob([thumb.data as BlobPart], { type: 'image/jpeg' });
      return URL.createObjectURL(blob);
    }
    if (thumb.format === 'bitmap') {
      // Raw RGB888 bitmap -> draw onto a canvas and export.
      const { width, height, data } = thumb;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d')!;
      const id = ctx.createImageData(width, height);
      for (let i = 0, j = 0; i < width * height; i++) {
        id.data[j++] = data[i * 3];
        id.data[j++] = data[i * 3 + 1];
        id.data[j++] = data[i * 3 + 2];
        id.data[j++] = 255;
      }
      ctx.putImageData(id, 0, 0);
      return canvas.toDataURL('image/jpeg', 0.8);
    }
    return null;
  } catch {
    return null;
  } finally {
    terminate(raw);
  }
}
