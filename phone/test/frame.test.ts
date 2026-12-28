import { expect, test } from "vitest";
import { frameTilted } from "../src/frame";

const frame = { left: 171, right: 119, top: 143, bottom: 179 };
const DISTANCE = 996;

/** Projects the corners of the box the way the map's camera does. */
function corners(width: number, height: number, pitch: number) {
  const { scale, x, y } = frameTilted(width, height, frame, pitch, DISTANCE);
  const angle = (pitch * Math.PI) / 180;
  return [-1, 1].flatMap((sx) =>
    [-1, 1].map((sy) => {
      const px = ((sx * width) / 2 - x) * scale;
      const py = ((sy * height) / 2 - y) * scale;
      const size = DISTANCE / (DISTANCE + py * Math.sin(angle));
      return { x: px * size, y: py * Math.cos(angle) * size };
    }),
  );
}

test.each([
  [100, 100, 0],
  [100, 180, 62],
  [400, 60, 62],
  [40, 900, 62],
])("a %i by %i box at pitch %i fills the frame without leaving it", (width, height, pitch) => {
  const points = corners(width, height, pitch);
  const left = -Math.min(...points.map((p) => p.x));
  const right = Math.max(...points.map((p) => p.x));
  const top = Math.max(...points.map((p) => p.y));
  const bottom = -Math.min(...points.map((p) => p.y));
  for (const [edge, limit] of [[left, frame.left], [right, frame.right], [top, frame.top], [bottom, frame.bottom]]) {
    expect(edge).toBeLessThanOrEqual(limit + 1);
  }
  const fills = Math.max((left + right) / (frame.left + frame.right), (top + bottom) / (frame.top + frame.bottom));
  expect(fills).toBeGreaterThan(0.98);
});
