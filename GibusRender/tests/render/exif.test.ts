import { describe, expect, it } from "vitest";
import { cameraFocalRatio, readCameraExif, FULL_FRAME_DIAGONAL_MM } from "@/lib/render/exif";

type Entry = { tag: number; type: 3 | 4; value: number };

/** TIFF minimo con IFD0 (orientamento, puntatore Exif) e IFD Exif, nell'ordine di byte scelto. */
function tiff(little: boolean, ifd0: Entry[], exif: Entry[]): Uint8Array {
  const entriesSize = (n: number) => 2 + n * 12 + 4;
  const ifd0Entries = [...ifd0, { tag: 0x8769, type: 4 as const, value: 0 }];
  const ifd0Off = 8;
  const exifOff = ifd0Off + entriesSize(ifd0Entries.length);
  ifd0Entries[ifd0Entries.length - 1].value = exifOff;
  const buf = new DataView(new ArrayBuffer(exifOff + entriesSize(exif.length)));
  const u8 = new Uint8Array(buf.buffer);
  u8.set(little ? [0x49, 0x49] : [0x4d, 0x4d], 0);
  buf.setUint16(2, 42, little);
  buf.setUint32(4, ifd0Off, little);
  const writeIfd = (off: number, entries: Entry[]) => {
    buf.setUint16(off, entries.length, little);
    entries.forEach((e, i) => {
      const p = off + 2 + i * 12;
      buf.setUint16(p, e.tag, little);
      buf.setUint16(p + 2, e.type, little);
      buf.setUint32(p + 4, 1, little);
      if (e.type === 3) buf.setUint16(p + 8, e.value, little);
      else buf.setUint32(p + 8, e.value, little);
    });
    buf.setUint32(off + 2 + entries.length * 12, 0, little);
  };
  writeIfd(ifd0Off, ifd0Entries);
  writeIfd(exifOff, exif);
  return u8;
}

/** JPEG con il segmento APP1 Exif davanti a dati qualsiasi. */
function jpegWith(t: Uint8Array): Uint8Array {
  const header = [0xff, 0xd8, 0xff, 0xe1, 0, 0, ...Array.from("Exif").map((c) => c.charCodeAt(0)), 0, 0];
  const len = 2 + 6 + t.length;
  header[4] = len >> 8;
  header[5] = len & 0xff;
  const tail = [0xff, 0xdb, 0, 4, 1, 2, 0xff, 0xd9];
  return new Uint8Array([...header, ...t, ...tail]);
}

const iphone = (little: boolean) =>
  tiff(
    little,
    [{ tag: 0x0112, type: 3, value: 1 }],
    [
      { tag: 0xa405, type: 3, value: 26 },
      { tag: 0xa002, type: 4, value: 4032 },
      { tag: 0xa003, type: 4, value: 3024 },
    ],
  );

describe("readCameraExif", () => {
  it("legge focale equivalente, dimensioni e orientamento (little endian)", () => {
    expect(readCameraExif(jpegWith(iphone(true)))).toEqual({
      focal35mm: 26,
      pixelWidth: 4032,
      pixelHeight: 3024,
      orientation: 1,
    });
  });

  it("legge anche i file big endian e le dimensioni SHORT", () => {
    const t = tiff(
      false,
      [{ tag: 0x0112, type: 3, value: 6 }],
      [
        { tag: 0xa405, type: 3, value: 52 },
        { tag: 0xa002, type: 3, value: 4000 },
        { tag: 0xa003, type: 3, value: 3000 },
      ],
    );
    expect(readCameraExif(jpegWith(t))).toEqual({ focal35mm: 52, pixelWidth: 4000, pixelHeight: 3000, orientation: 6 });
  });

  it("trova l'Exif anche dentro un contenitore qualsiasi (HEIC)", () => {
    const t = iphone(false);
    const heicLike = new Uint8Array([
      ...new Array(300).fill(7),
      ...Array.from("Exif").map((c) => c.charCodeAt(0)),
      0,
      0,
      ...t,
      ...new Array(50).fill(0),
    ]);
    expect(readCameraExif(heicLike)?.focal35mm).toBe(26);
  });

  it("restituisce null senza Exif, con dati troncati o senza focale", () => {
    expect(readCameraExif(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
    const full = jpegWith(iphone(true));
    expect(readCameraExif(full.slice(0, 30))).toBeNull();
    const noFocal = tiff(true, [], [{ tag: 0xa002, type: 4, value: 4032 }]);
    expect(readCameraExif(jpegWith(noFocal))).toEqual({
      focal35mm: null,
      pixelWidth: 4032,
      pixelHeight: null,
      orientation: 1,
    });
  });

  it("non va in loop né esce dai limiti con puntatori sbagliati", () => {
    const t = iphone(true);
    const dv = new DataView(t.buffer);
    dv.setUint32(4, 0xfffffff0, true); // IFD0 fuori dal file
    expect(readCameraExif(jpegWith(t))).toBeNull();
  });
});

describe("cameraFocalRatio", () => {
  const exif = { focal35mm: 26, pixelWidth: 4032, pixelHeight: 3024, orientation: 1 };

  it("converte la focale equivalente in rapporto sulla diagonale", () => {
    expect(cameraFocalRatio(exif, 1280, 960)).toBeCloseTo(26 / FULL_FRAME_DIAGONAL_MM, 6);
    expect(cameraFocalRatio(exif, 1280, 960)).toBeCloseTo(0.601, 3);
  });

  it("con l'orientamento ruotato confronta le proporzioni scambiate", () => {
    expect(cameraFocalRatio({ ...exif, orientation: 6 }, 960, 1280)).toBeCloseTo(0.601, 3);
    expect(cameraFocalRatio({ ...exif, orientation: 1 }, 960, 1280)).toBeNull();
  });

  it("scarta le foto ritagliate (proporzioni diverse da quelle della fotocamera)", () => {
    expect(cameraFocalRatio(exif, 1280, 720)).toBeNull();
  });

  it("senza dimensioni nell'Exif si fida della focale", () => {
    expect(cameraFocalRatio({ ...exif, pixelWidth: null, pixelHeight: null }, 1280, 720)).toBeCloseTo(0.601, 3);
  });

  it("scarta focali mancanti o fuori dall'intervallo plausibile", () => {
    expect(cameraFocalRatio({ ...exif, focal35mm: null }, 1280, 960)).toBeNull();
    expect(cameraFocalRatio({ ...exif, focal35mm: 0 }, 1280, 960)).toBeNull();
    expect(cameraFocalRatio({ ...exif, focal35mm: 8 }, 1280, 960)).toBeNull();
    expect(cameraFocalRatio({ ...exif, focal35mm: 400 }, 1280, 960)).toBeNull();
    expect(cameraFocalRatio(null, 1280, 960)).toBeNull();
  });
});
