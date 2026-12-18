export interface BoundingBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SceneNodeGeometry {
  readonly id: string;
  readonly zIndex: number;
  readonly bounds: BoundingBox;
  readonly textClipped: boolean;
}

export interface SpatialGeometrySnapshot {
  readonly schemaVersion: "1.0";
  readonly viewport: BoundingBox;
  readonly nodes: readonly SceneNodeGeometry[];
}

export function isValidBoundingBox(box: BoundingBox): boolean {
  return (
    Number.isFinite(box.x) &&
    Number.isFinite(box.y) &&
    Number.isFinite(box.width) &&
    Number.isFinite(box.height) &&
    box.width >= 0 &&
    box.height >= 0
  );
}

export function containsPoint(box: BoundingBox, px: number, py: number): boolean {
  return (
    px >= box.x &&
    px <= box.x + box.width &&
    py >= box.y &&
    py <= box.y + box.height
  );
}
