// Bozza 3D del prodotto: montanti, travi e copertura costruiti in millimetri dal volume
// e proiettati sulla foto con la stessa posa della camera. Il modello riceve la foto con
// la bozza già al suo posto e deve solo renderla fotorealistica: la posizione non dipende
// più da quanto segue le coordinate del prompt.
// Modulo puro (niente sharp, Prisma o React): restituisce SVG e poligoni.
import type { CoverType } from "@/lib/catalog/types";
import type { Point } from "./geometry";
import { project, type Pose, type Vec3, type Volume, type VolumeDims } from "./volume";

/** Sezioni tipiche dei profili Gibus (mm): abbastanza fedeli per la bozza. */
export const MOCKUP_SIZES = {
  post: 150,
  beamHeight: 220,
  beamThickness: 120,
  louvreWidth: 180,
  louvreGap: 30,
  louvreThickness: 40,
  canopyThickness: 20,
  /** Interasse dei frangitratta del telo. */
  tensionBarPitch: 700,
  tensionBarSize: 50,
  /** Profilo di attacco a muro (solo a filo muro): spessore e quanto scende sotto la trave. */
  wallPlateThickness: 30,
  wallPlateDrop: 160,
} as const;

/** Allargamento della sagoma d'ombra, in multipli di quello della sagoma stretta. */
export const SHADE_GROW = 2;

/** Colore della struttura quando non è stata scelta una finitura (antracite). */
export const DEFAULT_STRUCTURE_HEX = "#383e42";
/** Colore del telo nella bozza: neutro chiaro, il modello lo rifinisce dal prompt. */
export const CANOPY_HEX = "#dcd8cf";

export type MockupFace = { points: Point[]; fill: string; depth: number };

export type Mockup = {
  /** Facce visibili, già ordinate dalla più lontana alla più vicina. */
  faces: MockupFace[];
  /** Impronta a terra (ombre): quadrilatero dei vertici a terra. */
  footprint: Point[];
  /**
   * Muro dietro la pergola (ombre sulla parete): sul piano del muro, largo quanto il
   * volume, da terra all'altezza a muro. Ordine: terra sx, terra dx, alto dx, alto sx.
   */
  wall: Point[];
};

type Part = { corners: Vec3[]; colour: string };

/**
 * Scatola con le quote alte che possono seguire la pendenza: corners in ordine
 * 0-3 in basso (x0z0, x1z0, x1z1, x0z1), 4-7 in alto nello stesso ordine.
 */
function slopedBox(
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  bottom: (z: number) => number,
  top: (z: number) => number,
): Vec3[] {
  return [
    [x0, bottom(z0), z0],
    [x1, bottom(z0), z0],
    [x1, bottom(z1), z1],
    [x0, bottom(z1), z1],
    [x0, top(z0), z0],
    [x1, top(z0), z0],
    [x1, top(z1), z1],
    [x0, top(z1), z1],
  ];
}

/** Facce della scatola come indici dei vertici, con la normale nel mondo (approssimata). */
const BOX_FACES: { idx: [number, number, number, number]; normal: Vec3 }[] = [
  { idx: [0, 1, 2, 3], normal: [0, -1, 0] },
  { idx: [4, 5, 6, 7], normal: [0, 1, 0] },
  { idx: [0, 1, 5, 4], normal: [0, 0, -1] },
  { idx: [3, 2, 6, 7], normal: [0, 0, 1] },
  { idx: [0, 3, 7, 4], normal: [-1, 0, 0] },
  { idx: [1, 2, 6, 5], normal: [1, 0, 0] },
];

/** Luminosità per orientamento: sopra chiaro, sotto scuro, fronte e lati intermedi. */
function shadeFactor(n: Vec3): number {
  if (n[1] > 0.5) return 1.0;
  if (n[1] < -0.5) return 0.58;
  if (Math.abs(n[2]) > 0.5) return 0.82;
  return 0.7;
}

function parseHex(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const v = m ? parseInt(m[1], 16) : parseInt(DEFAULT_STRUCTURE_HEX.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function shade(hex: string, k: number): string {
  const [r, g, b] = parseHex(hex);
  // Sui colori molto scuri la sola moltiplicazione non si vede: si aggiunge un minimo di luce.
  const f = (c: number) => Math.max(0, Math.min(255, Math.round(c * k + 18 * (k - 0.58))));
  return `rgb(${f(r)},${f(g)},${f(b)})`;
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const rot = (pose: Pose, v: Vec3): Vec3 => [dot(pose.R[0] as Vec3, v), dot(pose.R[1] as Vec3, v), dot(pose.R[2] as Vec3, v)];
const toCam = (pose: Pose, p: Vec3): Vec3 => {
  const r = rot(pose, p);
  return [r[0] + pose.t[0], r[1] + pose.t[1], r[2] + pose.t[2]];
};

/** Parti della struttura in mm, nel sistema del volume. */
export function mockupParts(
  volume: Volume,
  dims: VolumeDims,
  coverType: CoverType,
  structureHex: string,
): Part[] {
  const S = MOCKUP_SIZES;
  const { box } = volume;
  const x0 = box.offsetXMm;
  const x1 = x0 + dims.widthMm;
  const z0 = box.distanceMm;
  const z1 = z0 + dims.depthMm;
  const D = Math.max(1, z1 - z0);
  const h = (z: number) => box.wallHeightMm + ((box.frontHeightMm - box.wallHeightMm) * (z - z0)) / D;
  const below = (mm: number) => (z: number) => h(z) - mm;
  const ground = () => 0;
  const parts: Part[] = [];
  const add = (corners: Vec3[], colour = structureHex) => parts.push({ corners, colour });

  // Montanti: quadrati, dentro l'ingombro anche quando sono agli estremi.
  const post = (t: number, zBack: number, zFront: number) => {
    const cx = x0 + t * dims.widthMm;
    const px0 = Math.min(Math.max(cx - S.post / 2, x0), x1 - S.post);
    add(slopedBox(px0, px0 + S.post, zBack, zFront, ground, below(0)));
  };
  for (const t of volume.frontPosts) post(t, z1 - S.post, z1);
  if (box.distanceMm > 0) for (const t of volume.rearPosts) post(t, z0, z0 + S.post);

  // Telaio: trave anteriore, posteriore (a muro o sui montanti) e laterali.
  const T = S.beamThickness;
  // A filo muro, un profilo piatto contro la parete, più alto della trave posteriore:
  // dice al modello che lì la pergola è fissata al muro.
  if (box.distanceMm === 0) {
    add(slopedBox(x0, x1, z0, z0 + S.wallPlateThickness, below(S.beamHeight + S.wallPlateDrop), below(0)));
  }
  add(slopedBox(x0, x1, z1 - T, z1, below(S.beamHeight), below(0)));
  add(slopedBox(x0, x1, z0, z0 + T, below(S.beamHeight), below(0)));
  add(slopedBox(x0, x0 + T, z0 + T, z1 - T, below(S.beamHeight), below(0)));
  add(slopedBox(x1 - T, x1, z0 + T, z1 - T, below(S.beamHeight), below(0)));

  // Copertura, dentro il telaio.
  const ix0 = x0 + T;
  const ix1 = x1 - T;
  const iz0 = z0 + T;
  const iz1 = z1 - T;
  if (coverType === "TELO") {
    add(slopedBox(ix0, ix1, iz0, iz1, below(60 + S.canopyThickness), below(60)), CANOPY_HEX);
    for (let z = iz0 + S.tensionBarPitch; z < iz1 - S.tensionBarSize; z += S.tensionBarPitch) {
      add(slopedBox(ix0, ix1, z, z + S.tensionBarSize, below(60 + S.canopyThickness + S.tensionBarSize), below(60 + S.canopyThickness)));
    }
  } else {
    // Lamelle parallele al muro, distribuite in profondità.
    const pitch = S.louvreWidth + S.louvreGap;
    const n = Math.max(1, Math.floor((iz1 - iz0 + S.louvreGap) / pitch));
    const start = iz0 + (iz1 - iz0 - (n * pitch - S.louvreGap)) / 2;
    for (let i = 0; i < n; i++) {
      const a = start + i * pitch;
      add(slopedBox(ix0, ix1, a, a + S.louvreWidth, below(50 + S.louvreThickness), below(50)));
    }
  }
  return parts;
}

/**
 * Ritocchi fini dei vertici (nudges) propagati a un punto interno: interpolazione
 * trilineare fra gli 8 vertici del volume, come fa projectVolume per i montanti.
 */
function nudgeAt(volume: Volume, dims: VolumeDims, p: Vec3): Point {
  const n = volume.nudges;
  if (!n) return { x: 0, y: 0 };
  const { box } = volume;
  const u = Math.min(1, Math.max(0, (p[0] - box.offsetXMm) / dims.widthMm));
  const w = Math.min(1, Math.max(0, (p[2] - box.distanceMm) / dims.depthMm));
  const top = box.wallHeightMm + (box.frontHeightMm - box.wallHeightMm) * w;
  const v = Math.min(1, Math.max(0, p[1] / Math.max(1, top)));
  const bil = (a: Point, b: Point, c: Point, d: Point) => ({
    // a: muro-sx, b: muro-dx, c: fronte-dx, d: fronte-sx
    x: (1 - w) * ((1 - u) * a.x + u * b.x) + w * ((1 - u) * d.x + u * c.x),
    y: (1 - w) * ((1 - u) * a.y + u * b.y) + w * ((1 - u) * d.y + u * c.y),
  });
  const lo = bil(n[0], n[1], n[2], n[3]);
  const hi = bil(n[4], n[5], n[6], n[7]);
  return { x: lo.x + (hi.x - lo.x) * v, y: lo.y + (hi.y - lo.y) * v };
}

/** Facce visibili della bozza, ordinate per il disegno (pittore). */
export function buildMockup(
  volume: Volume,
  dims: VolumeDims,
  pose: Pose,
  coverType: CoverType,
  structureHex: string | null | undefined,
): Mockup {
  const hex = structureHex && /^#?[0-9a-f]{6}$/i.test(structureHex.trim()) ? structureHex : DEFAULT_STRUCTURE_HEX;
  const parts = mockupParts(volume, dims, coverType, hex);
  const toImage = (p: Vec3): Point | null => {
    const q = project(pose, p);
    if (!q) return null;
    const d = nudgeAt(volume, dims, p);
    return { x: q.x + d.x, y: q.y + d.y };
  };

  const faces: MockupFace[] = [];
  for (const part of parts) {
    const cam = part.corners.map((c) => toCam(pose, c));
    for (const f of BOX_FACES) {
      const centre = f.idx.reduce<Vec3>(
        (s, i) => [s[0] + cam[i][0] / 4, s[1] + cam[i][1] / 4, s[2] + cam[i][2] / 4],
        [0, 0, 0],
      );
      // Faccia rivolta alla camera: normale (in camera) opposta alla direzione di vista.
      const nCam = rot(pose, f.normal);
      if (dot(nCam, centre) >= 0) continue;
      const pts = f.idx.map((i) => toImage(part.corners[i]));
      if (pts.some((p) => p === null)) continue;
      faces.push({
        points: pts as Point[],
        fill: shade(part.colour, shadeFactor(f.normal)),
        depth: Math.hypot(centre[0], centre[1], centre[2]),
      });
    }
  }
  faces.sort((a, b) => b.depth - a.depth);

  const { box } = volume;
  const z0 = box.distanceMm;
  const z1 = z0 + dims.depthMm;
  const x0 = box.offsetXMm;
  const x1 = x0 + dims.widthMm;
  const footprint = ([[x0, 0, z0], [x1, 0, z0], [x1, 0, z1], [x0, 0, z1]] as Vec3[])
    .map(toImage)
    .filter((p): p is Point => p !== null);
  const wall = ([[x0, 0, 0], [x1, 0, 0], [x1, box.wallHeightMm, 0], [x0, box.wallHeightMm, 0]] as Vec3[])
    .map(toImage)
    .filter((p): p is Point => p !== null);
  return { faces, footprint, wall };
}

const n1 = (v: number) => Math.round(v * 10) / 10;
const ptsAttr = (pts: Point[], w: number, h: number) => pts.map((p) => `${n1(p.x * w)},${n1(p.y * h)}`).join(" ");

/** SVG della bozza a colori, grande quanto la foto (da sovrapporre). */
export function mockupSvg(mockup: Mockup, width: number, height: number): string {
  const sw = Math.max(1, Math.round(0.0008 * Math.hypot(width, height)));
  const polys = mockup.faces.map(
    (f) =>
      `<polygon points="${ptsAttr(f.points, width, height)}" fill="${f.fill}" stroke="${f.fill}" stroke-width="${sw}" stroke-linejoin="round"/>`,
  );
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    polys.join("") +
    "</svg>"
  );
}

/**
 * SVG in bianco e nero della sagoma stretta: la struttura (allargata di `growPx` per
 * lasciare spazio a bordi e contorni) più l'impronta a terra, dove cadono le ombre.
 * Il muro dietro la pergola (porte, finestre) resta fuori.
 */
export function mockupMaskSvg(mockup: Mockup, width: number, height: number, growPx: number): string {
  const polys = mockup.faces.map(
    (f) =>
      `<polygon points="${ptsAttr(f.points, width, height)}" fill="#fff" stroke="#fff" stroke-width="${2 * growPx}" stroke-linejoin="round"/>`,
  );
  const foot =
    mockup.footprint.length >= 3
      ? `<polygon points="${ptsAttr(mockup.footprint, width, height)}" fill="#fff" stroke="#fff" stroke-width="${2 * growPx}" stroke-linejoin="round"/>`
      : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect width="${width}" height="${height}" fill="#000"/>` +
    foot +
    polys.join("") +
    "</svg>"
  );
}

/**
 * SVG in bianco e nero dell'area d'ombra: il muro dietro la pergola e l'impronta a terra,
 * allargati di SHADE_GROW·growPx per le ombre che cadono un po' più in là. Lì la
 * ricomposizione prende dal modello solo lo scurimento (vedi shadow.ts), non i pixel.
 */
export function mockupShadeSvg(mockup: Mockup, width: number, height: number, growPx: number): string {
  const stroke = 2 * growPx * SHADE_GROW;
  const polys = [mockup.wall, mockup.footprint]
    .filter((pts) => pts.length >= 3)
    .map(
      (pts) =>
        `<polygon points="${ptsAttr(pts, width, height)}" fill="#fff" stroke="#fff" stroke-width="${stroke}" stroke-linejoin="round"/>`,
    );
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect width="${width}" height="${height}" fill="#000"/>` +
    polys.join("") +
    "</svg>"
  );
}
