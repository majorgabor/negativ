import piexif from 'piexifjs';
import type { ExportMeta } from './types';

const px = piexif as unknown as {
  ImageIFD: Record<string, number>;
  ExifIFD: Record<string, number>;
  GPSIFD: Record<string, number>;
  GPSHelper: { degToDmsRational: (deg: number) => number[][] };
  dump: (d: unknown) => string;
  insert: (exif: string, jpeg: string) => string;
};

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** Convert a datetime-local value to EXIF's "YYYY:MM:DD HH:MM:SS" format. */
function toExifDate(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}:${pad(d.getMonth() + 1)}:${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes(),
  )}:${pad(d.getSeconds())}`;
}

export function hasMeta(m: ExportMeta): boolean {
  return !!(m.date || m.place || m.lat || m.lng);
}

/**
 * Insert the user's date / place / GPS into a JPEG data URL and return the new
 * data URL. Returns the input unchanged if there's nothing to write or on error.
 */
export function insertExif(jpegDataUrl: string, m: ExportMeta): string {
  if (!hasMeta(m)) return jpegDataUrl;
  const zeroth: Record<number, unknown> = {};
  const exif: Record<number, unknown> = {};
  const gps: Record<number, unknown> = {};

  const date = toExifDate(m.date);
  if (date) {
    exif[px.ExifIFD.DateTimeOriginal] = date;
    exif[px.ExifIFD.DateTimeDigitized] = date;
    zeroth[px.ImageIFD.DateTime] = date;
  }
  if (m.place) zeroth[px.ImageIFD.ImageDescription] = m.place;

  const lat = parseFloat(m.lat);
  const lng = parseFloat(m.lng);
  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    gps[px.GPSIFD.GPSLatitudeRef] = lat >= 0 ? 'N' : 'S';
    gps[px.GPSIFD.GPSLatitude] = px.GPSHelper.degToDmsRational(Math.abs(lat));
    gps[px.GPSIFD.GPSLongitudeRef] = lng >= 0 ? 'E' : 'W';
    gps[px.GPSIFD.GPSLongitude] = px.GPSHelper.degToDmsRational(Math.abs(lng));
  }

  try {
    const exifStr = px.dump({ '0th': zeroth, Exif: exif, GPS: gps });
    return px.insert(exifStr, jpegDataUrl);
  } catch (e) {
    console.error('EXIF insert failed', e);
    return jpegDataUrl;
  }
}
