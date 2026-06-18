import type { Vec3 } from './types';

/**
 * A film "look" preset. These are tasteful approximations of popular stocks,
 * not scientific film profiles — they nudge contrast, saturation, white
 * balance and per-channel gamma to evoke each stock's character.
 */
export interface Preset {
  name: string;
  contrast: number;
  saturation: number;
  temp: number;
  tint: number;
  gamma: Vec3;
}

export const PRESETS: Preset[] = [
  { name: 'Neutral', contrast: 0.0, saturation: 1.0, temp: 0.0, tint: 0.0, gamma: [1.0, 1.0, 1.0] },

  // --- Kodak: warm, low-to-medium contrast, smooth highlights, flattering skin ---
  { name: 'Kodak Portra 400', contrast: -0.08, saturation: 1.05, temp: 0.12, tint: 0.05, gamma: [0.94, 1.0, 1.06] },
  { name: 'Kodak Portra 160', contrast: -0.05, saturation: 1.0, temp: 0.08, tint: 0.04, gamma: [0.96, 1.0, 1.04] },
  { name: 'Kodak Gold 200', contrast: 0.06, saturation: 1.2, temp: 0.22, tint: 0.02, gamma: [0.9, 1.0, 1.12] },
  { name: 'Kodak ColorPlus 200', contrast: 0.08, saturation: 1.12, temp: 0.18, tint: 0.04, gamma: [0.92, 1.0, 1.08] },
  { name: 'Kodak UltraMax 400', contrast: 0.12, saturation: 1.22, temp: 0.16, tint: 0.0, gamma: [0.92, 1.0, 1.06] },
  { name: 'Kodak Ektar 100', contrast: 0.16, saturation: 1.32, temp: 0.06, tint: 0.0, gamma: [0.95, 1.0, 1.02] },

  // --- Fuji: cooler, slightly green, punchier ---
  { name: 'Fuji C200', contrast: 0.08, saturation: 1.12, temp: -0.06, tint: -0.06, gamma: [1.02, 1.0, 0.97] },
  { name: 'Fuji Superia 400', contrast: 0.1, saturation: 1.16, temp: -0.1, tint: -0.08, gamma: [1.05, 1.0, 0.95] },
  { name: 'Fuji Pro 400H', contrast: -0.05, saturation: 1.0, temp: -0.06, tint: -0.12, gamma: [1.0, 1.0, 0.94] },
  { name: 'Fuji Velvia 50', contrast: 0.24, saturation: 1.45, temp: -0.04, tint: -0.04, gamma: [1.06, 1.0, 0.96] },

  // --- Cinema / cross-process flavours ---
  { name: 'CineStill 800T', contrast: 0.05, saturation: 1.1, temp: -0.18, tint: 0.06, gamma: [1.0, 1.0, 0.9] },
  { name: 'Black & White', contrast: 0.1, saturation: 0.0, temp: 0.0, tint: 0.0, gamma: [1.0, 1.0, 1.0] },

  // --- Corrections (gentle nudges; use the white-balance picker for precision) ---
  // Cold / cool flash (e.g. unfiltered LED or electronic flash) leaves a blue
  // cast; warm it slightly.
  { name: 'Cool flash fix', contrast: 0.02, saturation: 1.02, temp: 0.12, tint: 0.03, gamma: [0.97, 1.0, 1.05] },
  { name: 'Warm light fix', contrast: 0.02, saturation: 1.02, temp: -0.12, tint: -0.02, gamma: [1.05, 1.0, 0.97] },
];

export function findPreset(name: string): Preset | undefined {
  return PRESETS.find((p) => p.name === name);
}
