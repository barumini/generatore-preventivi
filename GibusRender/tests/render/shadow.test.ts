import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { compositeRaw } from "@/lib/render/image";
import { shadowFactor } from "@/lib/render/shadow";

const W = 200;
const H = 120;

/** Foto finta: muro beige con un po' di grana. */
function wall(): Buffer {
  const raw = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    const n = ((i * 7919) % 9) - 4;
    raw[i * 3] = 200 + n;
    raw[i * 3 + 1] = 180 + n;
    raw[i * 3 + 2] = 150 + n;
  }
  return raw;
}

/** Copia di `src` con il rettangolo [x0,x1)×[y0,y1) trasformato da `f`. */
function paint(src: Buffer, x0: number, x1: number, y0: number, y1: number, f: (c: number) => number): Buffer {
  const out = Buffer.from(src);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) for (let c = 0; c < 3; c++) {
    const o = (y * W + x) * 3 + c;
    out[o] = Math.max(0, Math.min(255, Math.round(f(out[o]))));
  }
  return out;
}

const png = (raw: Buffer) => sharp(raw, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
const at = (b: Uint8Array, x: number, y: number) => b[y * W + x];
const lum = (raw: Buffer, x: number, y: number) => {
  const o = (y * W + x) * 3;
  return (raw[o] + raw[o + 1] + raw[o + 2]) / 3;
};

describe("shadowFactor", () => {
  it("un'ombra vera (muro scurito al 60%) passa; fuori dall'ombra il fattore è 1", async () => {
    const orig = wall();
    const f = await shadowFactor(orig, paint(orig, 40, 160, 20, 100, (c) => c * 0.6), W, H);
    expect(at(f, 100, 60) / 255).toBeCloseTo(0.6 / 0.94, 1);
    expect(at(f, 10, 10)).toBe(255);
  });

  it("schiarire o scurire appena (variazioni di esposizione del modello) non fa ombra", async () => {
    const orig = wall();
    const lighter = await shadowFactor(orig, paint(orig, 40, 160, 20, 100, (c) => c * 1.2), W, H);
    const tiny = await shadowFactor(orig, paint(orig, 40, 160, 20, 100, (c) => c * 0.96), W, H);
    expect(at(lighter, 100, 60)).toBe(255);
    expect(at(tiny, 100, 60)).toBe(255);
  });

  it("un oggetto quasi nero (pergola fuori posto) non è un'ombra", async () => {
    const orig = wall();
    const f = await shadowFactor(orig, paint(orig, 40, 160, 20, 100, () => 12), W, H);
    expect(at(f, 100, 60)).toBe(255);
  });
});

describe("compositeRaw con l'area d'ombra", () => {
  it("nell'area d'ombra prende solo lo scurimento, sulla foto originale; fuori resta la foto byte per byte", async () => {
    const orig = wall();
    // Il modello scurisce il muro e ci cambia anche la grana (righe nette): passa solo l'ombra.
    const gen = paint(orig, 40, 160, 20, 100, (c) => c * 0.6);
    for (let y = 20; y < 100; y += 4) for (let x = 40; x < 160; x++) gen[(y * W + x) * 3] = 0;
    const mask = await sharp(Buffer.alloc(W * H), { raw: { width: W, height: H, channels: 1 } }).png().toBuffer();
    const shade = Buffer.alloc(W * H);
    for (let y = 0; y < H; y++) for (let x = 30; x < 170; x++) shade[y * W + x] = 255;

    const out = await compositeRaw(await png(orig), await png(gen), mask, W, H, { alpha: Buffer.alloc(W * H), shade });

    expect(lum(out, 100, 60) / lum(orig, 100, 60)).toBeGreaterThan(0.55);
    expect(lum(out, 100, 60) / lum(orig, 100, 60)).toBeLessThan(0.75);
    // Le righe nette del modello non passano: resta la grana della foto, più scura.
    const row = (y: number) => out[(y * W + 100) * 3];
    expect(Math.abs(row(60) - row(61))).toBeLessThan(12);
    for (const x of [5, 25, 175, 195]) {
      const o = (60 * W + x) * 3;
      expect([out[o], out[o + 1], out[o + 2]]).toEqual([orig[o], orig[o + 1], orig[o + 2]]);
    }
  });
});
