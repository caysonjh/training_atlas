import { expect, test } from "vitest";
import type { Position } from "../src/geo";
import { buildHeat } from "../src/heat";

// About 8.5 m of latitude, well within normal GPS drift.
const DRIFT = 0.00008;
const street = (offset = 0, from = -111.9, to = -111.88): Position[] =>
  Array.from({ length: 41 }, (_, i) => [from + ((to - from) * i) / 40, 40.5 + offset]);
const countsAt = (heat: ReturnType<typeof buildHeat>) => new Set(heat.features.features.map((f) => f.properties.count));

test("the same street on different days is counted together despite GPS drift", () => {
  const heat = buildHeat([street(), street(DRIFT), street(-DRIFT), street()]);
  expect(heat.max).toBe(4);
  expect(countsAt(heat)).toContain(4);
});

test("a street run once stays at one", () => {
  const heat = buildHeat([street(), street(0.01)]);
  expect(heat.max).toBe(1);
  expect(heat.features.features).toHaveLength(2);
});

test("laps within one activity count once", () => {
  const out = street();
  expect(buildHeat([[...out, ...out.toReversed(), ...out]]).max).toBe(1);
});

test("a repeated street is drawn once, not once per activity", () => {
  const points = (lines: Position[][]) =>
    buildHeat(lines).features.features.reduce((sum, f) => sum + f.geometry.coordinates.length, 0);
  expect(points(Array.from({ length: 20 }, () => street()))).toBeLessThan(points([street()]) * 1.5);
});

test("a road that crosses a busy one has no gap at the crossing", () => {
  const crossing: Position[] = [[-111.89, 40.49], [-111.89, 40.51]];
  const drawn = buildHeat([street(), crossing]).features.features
    .filter((f) => f.geometry.coordinates.every(([lon]) => Math.abs(lon + 111.89) < 1e-9))
    .flatMap((f) => f.geometry.coordinates.map(([, lat]) => lat));
  drawn.sort((a, b) => a - b);
  const widest = Math.max(...drawn.slice(1).map((lat, i) => lat - drawn[i]));
  expect(drawn[0]).toBeCloseTo(40.49);
  expect(drawn.at(-1)).toBeCloseTo(40.51);
  expect(widest).toBeLessThan(0.0003);
});

test("no tracks gives an empty map", () => {
  expect(buildHeat([])).toEqual({ features: { type: "FeatureCollection", features: [] }, max: 0 });
});
