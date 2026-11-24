// Immagini della bozza 3D: la foto con la bozza disegnata (per il modello) e la sagoma
// stretta (per la ricomposizione). Solo lato server (sharp).
import sharp from "sharp";
import type { CoverType } from "@/lib/catalog/types";
import { dilationPx } from "./geometry";
import { buildMockup, mockupMaskSvg, mockupShadeSvg, mockupSvg } from "./mockup";
import type { Pose, Volume, VolumeDims } from "./volume";

export type MockupImages = {
  /** Foto con la bozza disegnata sopra, alle dimensioni della foto (PNG). */
  photo: Buffer;
  /** PNG in scala di grigi: 255 su struttura e impronta a terra, allargate di dilationPx. */
  mask: Buffer;
  /** PNG in scala di grigi dell'area d'ombra: muro dietro la pergola e terreno intorno. */
  shade: Buffer;
};

export async function renderMockup(
  photo: Buffer,
  volume: Volume,
  dims: VolumeDims,
  pose: Pose,
  coverType: CoverType,
  structureHex: string | null | undefined,
  width: number,
  height: number,
): Promise<MockupImages> {
  const mockup = buildMockup(volume, dims, pose, coverType, structureHex);
  // Allargata quanto la sagoma a mano: la sfumatura (metà allargamento) resta tutta fuori dalla struttura.
  const grow = dilationPx(width, height);
  const gray = (svg: string) =>
    sharp(Buffer.from(svg)).resize(width, height, { fit: "fill" }).extractChannel(0).png().toBuffer();
  const [drawn, mask, shade] = await Promise.all([
    sharp(photo)
      .resize(width, height, { fit: "fill" })
      .composite([{ input: Buffer.from(mockupSvg(mockup, width, height)), top: 0, left: 0 }])
      .png()
      .toBuffer(),
    gray(mockupMaskSvg(mockup, width, height, grow)),
    gray(mockupShadeSvg(mockup, width, height, grow)),
  ]);
  return { photo: drawn, mask, shade };
}
