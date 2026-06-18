export type Vec3 = [number, number, number];

/** All adjustable parameters for one image's conversion. */
export interface Params {
  /** Exposure in stops (0 = neutral, applied as 2^stops). */
  exposure: number;
  /** Contrast around mid-grey (-1..1, 0 = neutral). */
  contrast: number;
  /** Saturation (0 = greyscale, 1 = neutral, 2 = double). */
  saturation: number;
  /** Temperature: blue (-1) .. yellow/warm (+1). */
  temp: number;
  /** Tint: green (-1) .. magenta/red (+1). */
  tint: number;
  /** Linear RGB colour of the unexposed film base (orange mask). */
  filmBase: Vec3;
  /** Per-channel density black point (auto-levels: maps to 0). */
  blackPoint: Vec3;
  /** Per-channel density white point (auto-levels: maps to 1). */
  whitePoint: Vec3;
  /** Manual per-channel RGB gain (white balance / channel mixer; 1 = neutral). */
  channelGain: Vec3;
  /** Per-channel gamma from the selected film preset. */
  gamma: Vec3;
  /** Name of the applied film preset (for UI state). */
  preset: string;
}

export function defaultParams(): Params {
  return {
    exposure: 0,
    contrast: 0,
    saturation: 1,
    temp: 0,
    tint: 0,
    filmBase: [1, 1, 1],
    blackPoint: [0, 0, 0],
    whitePoint: [1, 1, 1],
    channelGain: [1, 1, 1],
    gamma: [1, 1, 1],
    preset: 'Neutral',
  };
}

export function cloneParams(p: Params): Params {
  return {
    ...p,
    filmBase: [...p.filmBase] as Vec3,
    blackPoint: [...p.blackPoint] as Vec3,
    whitePoint: [...p.whitePoint] as Vec3,
    channelGain: [...p.channelGain] as Vec3,
    gamma: [...p.gamma] as Vec3,
  };
}

/** The look settings that make sense to copy between images
 *  (everything except the per-frame film-base / level estimates). */
export function copyLook(from: Params, to: Params): Params {
  return {
    ...to,
    exposure: from.exposure,
    contrast: from.contrast,
    saturation: from.saturation,
    temp: from.temp,
    tint: from.tint,
    channelGain: [...from.channelGain] as Vec3,
    gamma: [...from.gamma] as Vec3,
    preset: from.preset,
  };
}

/** Copy only the film "look" (preset + tone/colour curve), leaving each image's
 *  own exposure and white balance intact. */
export function copyFilm(from: Params, to: Params): Params {
  return {
    ...to,
    contrast: from.contrast,
    saturation: from.saturation,
    temp: from.temp,
    tint: from.tint,
    gamma: [...from.gamma] as Vec3,
    preset: from.preset,
  };
}

/** Non-destructive crop + straighten. Rect is in fractions (0..1) of the
 *  straightened (rotated) image's bounding box. */
export interface CropState {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Straighten angle in degrees. */
  angle: number;
  /** Coarse orientation: number of 90° clockwise turns (0..3). */
  rotate90: number;
  enabled: boolean;
  /** Locked aspect ratio (width/height in pixels), or null for free. */
  aspect: number | null;
}

export function defaultCrop(): CropState {
  return { x: 0, y: 0, w: 1, h: 1, angle: 0, rotate90: 0, enabled: false, aspect: null };
}

export function cloneCrop(c: CropState): CropState {
  return { ...c };
}

export type ViewMode = 'positive' | 'negative';

/** One undo/redo snapshot. */
export interface HistoryEntry {
  params: Params;
  crop: CropState;
  label: string;
}

export type DocStatus = 'pending' | 'decoding' | 'ready' | 'error';

/** User-editable metadata written into the exported JPEG (EXIF). */
export interface ExportMeta {
  /** datetime-local value, e.g. "2024-06-13T14:30". */
  date: string;
  /** Free-text place, stored as EXIF ImageDescription. */
  place: string;
  /** GPS latitude / longitude as decimal-degree strings. */
  lat: string;
  lng: string;
}

export function defaultMeta(): ExportMeta {
  return { date: '', place: '', lat: '', lng: '' };
}

/** One uploaded image and all of its per-image edit state. */
export interface ImageDoc {
  id: string;
  name: string;
  buffer: ArrayBuffer;
  status: DocStatus;
  thumbUrl?: string;
  width?: number;
  height?: number;
  error?: string;
  /** Auto-settings have been applied once already. */
  autoApplied: boolean;
  params: Params;
  crop: CropState;
  meta: ExportMeta;
  history: HistoryEntry[];
  future: HistoryEntry[];
}

/** Decoded RAW image: linear RGBA, normalised 0..1, row-major, top-left origin. */
export interface DecodedImage {
  width: number;
  height: number;
  rgba: Float32Array;
  meta: Record<string, unknown>;
}
