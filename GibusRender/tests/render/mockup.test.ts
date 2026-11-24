import { describe, expect, it } from "vitest";
import {
  buildMockup,
  DEFAULT_STRUCTURE_HEX,
  MOCKUP_SIZES,
  mockupMaskSvg,
  mockupParts,
  mockupShadeSvg,
  mockupSvg,
  SHADE_GROW,
} from "@/lib/render/mockup";
import { projectVolume, type Volume } from "@/lib/render/volume";

const W = 1200;
const H = 900;
const dims = { widthMm: 4200, depthMm: 3800 };

function volume(over: Partial<Volume> = {}): Volume {
  return {
    ref: {
      corners: [
        { x: 0.3, y: 0.7 },
        { x: 0.6, y: 0.68 },
        { x: 0.6, y: 0.42 },
        { x: 0.3, y: 0.4 },
      ],
      widthMm: 4200,
      heightMm: 2400,
      baseMm: 0,
    },
    focalRatio: null,
    box: { offsetXMm: 0, distanceMm: 0, wallHeightMm: 2746, frontHeightMm: 2746 },
    frontPosts: [0, 1],
    rearPosts: [],
    nudges: null,
    ...over,
  };
}

function build(v: Volume, cover: "TELO" | "LAMELLE_ORIENTABILI" = "TELO", hex?: string | null) {
  const pv = projectVolume(v, dims, W, H);
  if (!pv.ok) throw new Error(pv.error);
  return { pv, mockup: buildMockup(v, dims, pv.pose, cover, hex) };
}

const bbox = (pts: { x: number; y: number }[]) => ({
  left: Math.min(...pts.map((p) => p.x)),
  right: Math.max(...pts.map((p) => p.x)),
  top: Math.min(...pts.map((p) => p.y)),
  bottom: Math.max(...pts.map((p) => p.y)),
});

describe("mockupParts", () => {
  it("un montante per ogni posizione, dentro l'ingombro anche agli estremi", () => {
    const parts = mockupParts(volume(), dims, "TELO", DEFAULT_STRUCTURE_HEX);
    const posts = parts.filter((p) => p.corners[0][1] === 0);
    expect(posts).toHaveLength(2);
    for (const p of posts) {
      for (const c of p.corners) {
        expect(c[0]).toBeGreaterThanOrEqual(0);
        expect(c[0]).toBeLessThanOrEqual(4200);
        expect(c[2]).toBeLessThanOrEqual(3800);
      }
    }
  });

  it("staccata dal muro: aggiunge i montanti posteriori", () => {
    const v = volume({ box: { offsetXMm: 0, distanceMm: 500, wallHeightMm: 2746, frontHeightMm: 2746 }, rearPosts: [0, 1] });
    const posts = mockupParts(v, dims, "TELO", DEFAULT_STRUCTURE_HEX).filter((p) => p.corners[0][1] === 0);
    expect(posts).toHaveLength(4);
  });

  it("a filo muro c'è il profilo di attacco, contro il muro e più alto della trave; staccata dal muro no", () => {
    const wallPlate = (v: Volume) =>
      mockupParts(v, dims, "TELO", DEFAULT_STRUCTURE_HEX).filter((p) => Math.max(...p.corners.map((c) => c[2])) <= MOCKUP_SIZES.wallPlateThickness);
    const plates = wallPlate(volume());
    expect(plates).toHaveLength(1);
    const ys = plates[0].corners.map((c) => c[1]);
    expect(Math.min(...ys)).toBeLessThan(2746 - MOCKUP_SIZES.beamHeight);
    expect(Math.max(...ys)).toBeLessThanOrEqual(2746);
    expect(Math.min(...plates[0].corners.map((c) => c[2]))).toBe(0);

    const detached = volume({ box: { offsetXMm: 0, distanceMm: 500, wallHeightMm: 2746, frontHeightMm: 2746 }, rearPosts: [0, 1] });
    expect(wallPlate(detached)).toHaveLength(0);
  });

  it("le lamelle sono molte, il telo è un pannello solo con i frangitratta", () => {
    const louvres = mockupParts(volume(), dims, "LAMELLE_ORIENTABILI", DEFAULT_STRUCTURE_HEX);
    const canopy = mockupParts(volume(), dims, "TELO", DEFAULT_STRUCTURE_HEX);
    expect(louvres.length).toBeGreaterThan(canopy.length + 10);
  });
});

describe("buildMockup", () => {
  it("la bozza sta dentro l'ingombro del volume proiettato", () => {
    const { pv, mockup } = build(volume());
    const box = bbox(pv.vertices);
    const drawn = bbox(mockup.faces.flatMap((f) => f.points));
    const eps = 1e-6;
    expect(drawn.left).toBeGreaterThanOrEqual(box.left - eps);
    expect(drawn.right).toBeLessThanOrEqual(box.right + eps);
    expect(drawn.top).toBeGreaterThanOrEqual(box.top - eps);
    expect(drawn.bottom).toBeLessThanOrEqual(box.bottom + eps);
  });

  it("facce ordinate dalla più lontana alla più vicina", () => {
    const { mockup } = build(volume(), "LAMELLE_ORIENTABILI");
    for (let i = 1; i < mockup.faces.length; i++) {
      expect(mockup.faces[i - 1].depth).toBeGreaterThanOrEqual(mockup.faces[i].depth);
    }
  });

  it("i montanti passano per i piedi calcolati da projectVolume", () => {
    const { pv, mockup } = build(volume());
    for (const post of pv.posts) {
      const near = mockup.faces.some((f) => {
        const b = bbox(f.points);
        return b.left - 0.01 <= post.foot.x && post.foot.x <= b.right + 0.01 && Math.abs(b.bottom - post.foot.y) < 0.01;
      });
      expect(near).toBe(true);
    }
  });

  it("i ritocchi dei vertici spostano anche la bozza", () => {
    const shift = { x: 0.02, y: 0 };
    const base = build(volume()).mockup;
    const moved = build(volume({ nudges: Array.from({ length: 8 }, () => shift) })).mockup;
    const a = bbox(base.faces.flatMap((f) => f.points));
    const b = bbox(moved.faces.flatMap((f) => f.points));
    expect(b.left - a.left).toBeCloseTo(0.02, 6);
    expect(b.right - a.right).toBeCloseTo(0.02, 6);
  });

  it("colore della finitura scelta; antracite se manca o non è valido", () => {
    const white = build(volume(), "TELO", "#F1ECE1").mockup;
    const none = build(volume(), "TELO", null).mockup;
    const bad = build(volume(), "TELO", "bianco").mockup;
    const lum = (fill: string) => {
      const [r, g, b] = fill.match(/\d+/g)!.map(Number);
      return r + g + b;
    };
    const structure = (m: typeof white) => m.faces.map((f) => lum(f.fill));
    expect(Math.max(...structure(white))).toBeGreaterThan(500);
    expect(Math.min(...structure(none))).toBeLessThan(200);
    expect(structure(bad)).toEqual(structure(none));
  });
});

describe("area d'ombra", () => {
  it("il muro dietro la pergola va da terra all'altezza a muro, largo quanto il volume", () => {
    const { pv, mockup } = build(volume());
    expect(mockup.wall).toHaveLength(4);
    // A filo muro coincide con la faccia posteriore del volume (vertici 0, 1, 5, 4).
    const back = [0, 1, 5, 4].map((i) => pv.vertices[i]);
    mockup.wall.forEach((p, i) => {
      expect(p.x).toBeCloseTo(back[i].x, 6);
      expect(p.y).toBeCloseTo(back[i].y, 6);
    });
  });

  it("staccata dal muro: l'area sul muro resta sul piano della parete, dietro il volume", () => {
    const v = volume({ box: { offsetXMm: 0, distanceMm: 800, wallHeightMm: 2746, frontHeightMm: 2746 }, rearPosts: [0, 1] });
    const { pv, mockup } = build(v);
    const wallFoot = bbox(mockup.wall);
    const rearFoot = bbox([pv.vertices[0], pv.vertices[1]]);
    expect(wallFoot.bottom).toBeLessThan(rearFoot.bottom); // più lontano dalla camera: più in alto
  });

  it("la sagoma d'ombra ha fondo nero, il muro e l'impronta a terra allargati", () => {
    const { mockup } = build(volume());
    const svg = mockupShadeSvg(mockup, W, H, 20);
    expect(svg).toContain('fill="#000"');
    expect(svg.match(/<polygon/g)!.length).toBe(2);
    expect(svg).toContain(`stroke-width="${2 * 20 * SHADE_GROW}"`);
  });
});

describe("SVG", () => {
  it("bozza e sagoma grandi quanto la foto; la sagoma ha fondo nero e l'impronta a terra", () => {
    const { mockup } = build(volume());
    const svg = mockupSvg(mockup, W, H);
    expect(svg).toContain(`width="${W}" height="${H}"`);
    expect(svg.match(/<polygon/g)!.length).toBe(mockup.faces.length);
    const mask = mockupMaskSvg(mockup, W, H, 20);
    expect(mask).toContain('fill="#000"');
    expect(mask.match(/<polygon/g)!.length).toBe(mockup.faces.length + 1);
    expect(mask).toContain('stroke-width="40"');
  });
});
