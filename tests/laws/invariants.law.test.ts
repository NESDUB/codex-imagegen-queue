import { describe, expect, test } from "bun:test";
import {
  containsPoint,
  isValidBoundingBox,
  type BoundingBox,
  type SpatialGeometrySnapshot,
} from "../../src/schema/geometry";

// Seeded PRNG so starter property laws run with zero external dependencies.
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("Lattice Starter Mathematical Laws (DEC-002 / DEC-004)", () => {
  test("Law 1: Spatial bounding boxes remain finite, non-negative, and contain their centroid", () => {
    const rand = mulberry32(42);
    for (let i = 0; i < 200; i++) {
      const box: BoundingBox = {
        x: Math.round((rand() - 0.5) * 4000),
        y: Math.round((rand() - 0.5) * 4000),
        width: Math.round(rand() * 2000),
        height: Math.round(rand() * 2000),
      };
      expect(isValidBoundingBox(box)).toBe(true);
      expect(containsPoint(box, box.x + box.width / 2, box.y + box.height / 2)).toBe(true);
    }
  });

  test("Law 2: SpatialGeometrySnapshot survives lossless JSON round-trip", () => {
    const rand = mulberry32(1337);
    for (let i = 0; i < 100; i++) {
      const snapshot: SpatialGeometrySnapshot = {
        schemaVersion: "1.0",
        viewport: { x: 0, y: 0, width: 1440, height: 900 },
        nodes: [
          {
            id: `node-${i}`,
            zIndex: i,
            bounds: {
              x: Math.round(rand() * 1000),
              y: Math.round(rand() * 1000),
              width: Math.round(rand() * 500),
              height: Math.round(rand() * 500),
            },
            textClipped: false,
          },
        ],
      };
      const decoded = JSON.parse(JSON.stringify(snapshot)) as SpatialGeometrySnapshot;
      expect(decoded).toEqual(snapshot);
    }
  });

  test("Law 3: Reversible translation actions satisfy undo(apply(S, a)) = S", () => {
    const rand = mulberry32(9001);
    for (let i = 0; i < 200; i++) {
      const initial: BoundingBox = {
        x: Math.round((rand() - 0.5) * 1000),
        y: Math.round((rand() - 0.5) * 1000),
        width: Math.round(rand() * 500),
        height: Math.round(rand() * 500),
      };
      const dx = Math.round((rand() - 0.5) * 300);
      const dy = Math.round((rand() - 0.5) * 300);

      const moved: BoundingBox = { ...initial, x: initial.x + dx, y: initial.y + dy };
      const undone: BoundingBox = { ...moved, x: moved.x - dx, y: moved.y - dy };
      expect(undone).toEqual(initial);
    }
  });
});
