// Ombre della pergola fuori dalla sagoma stretta (muro dietro, terreno intorno).
// Dal modello si prende solo quanto scurisce, in forma sfumata, e lo si applica alla
// foto originale: porte, finestre e grana del muro restano quelle vere.
import sharp from "sharp";

export const SHADOW_LIMITS = {
  /** Sotto questo rapporto di luminanza (modello / foto) è un oggetto scuro, non un'ombra. */
  objectBelow: 0.22,
  /** Da qui in su lo scurimento è trattato tutto come ombra (rampa da objectBelow). */
  shadowFrom: 0.32,
  /** Scurimenti più lievi (sopra questo rapporto) sono variazioni di esposizione: ignorati. */
  ignoreAbove: 0.94,
} as const;

/** Sfocatura del rapporto: abbastanza da cancellare grana e spostamenti di pochi pixel. */
export function shadowSigma(width: number, height: number): number {
  return Math.max(2, 0.004 * Math.hypot(width, height));
}

async function blurredLuma(rgb: Buffer, width: number, height: number, sigma: number): Promise<Buffer> {
  const luma = Buffer.alloc(width * height);
  for (let i = 0, j = 0; i < luma.length; i++, j += 3) {
    luma[i] = Math.round(0.299 * rgb[j] + 0.587 * rgb[j + 1] + 0.114 * rgb[j + 2]);
  }
  return sharp(luma, { raw: { width, height, channels: 1 } }).blur(sigma).extractChannel(0).raw().toBuffer();
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * Fattore d'ombra per pixel (255 = nessuna ombra), da moltiplicare sulla foto.
 * Rapporto fra le luminanze sfocate di immagine generata e foto: conta solo lo
 * scurimento (mai lo schiarimento), sotto ignoreAbove; un oggetto quasi nero
 * (rapporto sotto objectBelow) non è un'ombra e non passa.
 * @param original RGB grezzo a 3 canali della foto
 * @param generated RGB grezzo a 3 canali dell'immagine generata, stesse dimensioni
 */
export async function shadowFactor(
  original: Buffer,
  generated: Buffer,
  width: number,
  height: number,
): Promise<Uint8Array> {
  const sigma = shadowSigma(width, height);
  const [lo, lg] = await Promise.all([
    blurredLuma(original, width, height, sigma),
    blurredLuma(generated, width, height, sigma),
  ]);
  const { objectBelow, shadowFrom, ignoreAbove } = SHADOW_LIMITS;
  const out = new Uint8Array(width * height);
  for (let i = 0; i < out.length; i++) {
    const r = (lg[i] + 1) / (lo[i] + 1);
    if (r >= ignoreAbove) {
      out[i] = 255;
      continue;
    }
    const k = r / ignoreAbove; // continuo: 1 a ignoreAbove
    const s = smoothstep(objectBelow, shadowFrom, r);
    out[i] = Math.round(255 * (1 - s + s * k));
  }
  return out;
}
