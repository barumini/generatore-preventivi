// Lettura dei dati Exif della fotocamera che servono alla prospettiva del volume 3D.
// Modulo puro (niente DOM, sharp o Prisma): lo usa il browser sul file originale, prima
// che la preparazione della foto (canvas → JPEG) tolga i metadati.
import { FOCAL_RATIO_MAX, FOCAL_RATIO_MIN } from "./volume";

/** Diagonale del pieno formato 36×24 mm: la focale equivalente Exif è riferita a questa. */
export const FULL_FRAME_DIAGONAL_MM = Math.hypot(36, 24);

export type CameraExif = {
  /** Focale equivalente al pieno formato (tag 0xA405), in mm; null se manca. */
  focal35mm: number | null;
  /** Dimensioni dell'immagine registrate dalla fotocamera (tag 0xA002/0xA003). */
  pixelWidth: number | null;
  pixelHeight: number | null;
  /** Orientamento Exif (1–8); 1 se manca. */
  orientation: number;
};

const TAG_ORIENTATION = 0x0112;
const TAG_EXIF_IFD = 0x8769;
const TAG_FOCAL_35 = 0xa405;
const TAG_PIXEL_X = 0xa002;
const TAG_PIXEL_Y = 0xa003;
const TYPE_SHORT = 3;
const TYPE_LONG = 4;
/** Le foto dei telefoni hanno l'Exif all'inizio; nei HEIC può stare un po' più avanti. */
const SCAN_LIMIT = 16 * 1024 * 1024;
const MAX_ENTRIES = 512;

/** Posizione dell'intestazione TIFF dopo il primo "Exif\0\0" valido; -1 se non c'è. */
function findTiff(b: Uint8Array): number {
  const end = Math.min(b.length, SCAN_LIMIT) - 10;
  for (let i = 0; i <= end; i++) {
    if (b[i] !== 0x45 || b[i + 1] !== 0x78 || b[i + 2] !== 0x69 || b[i + 3] !== 0x66 || b[i + 4] !== 0 || b[i + 5] !== 0) {
      continue;
    }
    const t = i + 6;
    const ii = b[t] === 0x49 && b[t + 1] === 0x49 && b[t + 2] === 42 && b[t + 3] === 0;
    const mm = b[t] === 0x4d && b[t + 1] === 0x4d && b[t + 2] === 0 && b[t + 3] === 42;
    if (ii || mm) return t;
  }
  return -1;
}

/** Valori SHORT/LONG di una IFD, per tag. Null se la IFD esce dal file. */
function readIfd(dv: DataView, base: number, offset: number, little: boolean): Map<number, number> | null {
  const start = base + offset;
  if (offset < 8 || start + 2 > dv.byteLength) return null;
  const n = dv.getUint16(start, little);
  if (n > MAX_ENTRIES || start + 2 + n * 12 > dv.byteLength) return null;
  const out = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const p = start + 2 + i * 12;
    const tag = dv.getUint16(p, little);
    const type = dv.getUint16(p + 2, little);
    const count = dv.getUint32(p + 4, little);
    if (count !== 1) continue;
    if (type === TYPE_SHORT) out.set(tag, dv.getUint16(p + 8, little));
    else if (type === TYPE_LONG) out.set(tag, dv.getUint32(p + 8, little));
  }
  return out;
}

/** Dati Exif della fotocamera da un file JPEG o HEIC; null se non c'è un Exif leggibile. */
export function readCameraExif(bytes: Uint8Array): CameraExif | null {
  const base = findTiff(bytes);
  if (base < 0) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = bytes[base] === 0x49;
  if (base + 8 > dv.byteLength) return null;
  const ifd0 = readIfd(dv, base, dv.getUint32(base + 4, little), little);
  if (!ifd0) return null;
  const exifOffset = ifd0.get(TAG_EXIF_IFD);
  const exif = exifOffset !== undefined ? readIfd(dv, base, exifOffset, little) : null;
  const positive = (v: number | undefined) => (v !== undefined && v > 0 ? v : null);
  const orientation = ifd0.get(TAG_ORIENTATION);
  return {
    focal35mm: positive(exif?.get(TAG_FOCAL_35)),
    pixelWidth: positive(exif?.get(TAG_PIXEL_X)),
    pixelHeight: positive(exif?.get(TAG_PIXEL_Y)),
    orientation: orientation !== undefined && orientation >= 1 && orientation <= 8 ? orientation : 1,
  };
}

/** Scarto massimo tra le proporzioni della foto e quelle registrate dalla fotocamera. */
const ASPECT_TOLERANCE = 0.02;

/**
 * Rapporto focale / diagonale della foto (lo stesso di `Volume.focalRatio`) dai dati Exif.
 * Null se manca la focale, se è fuori dall'intervallo del volume o se la foto risulta
 * ritagliata (proporzioni diverse da quelle della fotocamera): ritagliando, la diagonale
 * cambia e la focale equivalente non vale più.
 */
export function cameraFocalRatio(exif: CameraExif | null, photoW: number, photoH: number): number | null {
  if (!exif?.focal35mm || !(photoW > 0) || !(photoH > 0)) return null;
  if (exif.pixelWidth && exif.pixelHeight) {
    // Orientamenti 5–8: la foto raddrizzata ha larghezza e altezza scambiate.
    const rotated = exif.orientation >= 5;
    const camAspect = rotated ? exif.pixelHeight / exif.pixelWidth : exif.pixelWidth / exif.pixelHeight;
    if (Math.abs(photoW / photoH / camAspect - 1) > ASPECT_TOLERANCE) return null;
  }
  const ratio = exif.focal35mm / FULL_FRAME_DIAGONAL_MM;
  return ratio >= FOCAL_RATIO_MIN && ratio <= FOCAL_RATIO_MAX ? ratio : null;
}
