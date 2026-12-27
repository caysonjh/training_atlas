import { expect, test } from "vitest";
import { lengthMeters, type Position } from "../src/geo";
import { buildGround } from "../src/ground";

const METER = 1 / 110_574;
/** A winding 10 km path, recorded with a slow GPS drift of about `drift` metres either way. */
const path = (drift = 0, seed = 0): Position[] =>
  Array.from({ length: 1000 }, (_, i) => [
    -111.9 + 0.002 * Math.sin(i / 60) + drift * METER * 1.3 * (Math.sin(i / 37 + seed) + Math.sin(i / 11 + seed * 2)),
    40.3 + i * 10 * METER + drift * METER * (Math.sin(i / 29 + seed * 3) + Math.sin(i / 13 + seed)),
  ]);
const real = lengthMeters(path());
const straight = (y: number, from = 0, to = 2000): Position[] => [
  [-111.9 + (from * METER) / Math.cos((40.5 * Math.PI) / 180), 40.5 + y * METER],
  [-111.9 + (to * METER) / Math.cos((40.5 * Math.PI) / 180), 40.5 + y * METER],
];

test("a route repeated ten times counts once despite GPS drift", () => {
  const { meters } = buildGround(Array.from({ length: 10 }, (_, i) => path(4, i)));
  expect(meters / real).toBeGreaterThan(0.95);
  expect(meters / real).toBeLessThan(1.1);
});

test("a new route is measured at its own length and drawn whole", () => {
  const { meters, lines } = buildGround([path()]);
  expect(Math.abs(meters - real) / real).toBeLessThan(0.02);
  expect(lines).toHaveLength(1);
  expect(lines[0][0]).toEqual(path()[0]);
  expect(lines[0].at(-1)).toEqual(path().at(-1));
});

test("roads 60 m apart are both counted", () => {
  expect(buildGround([straight(0), straight(60)]).meters).toBeCloseTo(4000, -2);
});

test("laps, and the way back, count once", () => {
  const out = straight(0);
  const { meters } = buildGround([[...out, ...out.toReversed(), ...out]]);
  expect(meters).toBeGreaterThan(1900);
  expect(meters).toBeLessThan(2200);
});

test("only the part that leaves a known road is new", () => {
  const { meters } = buildGround([straight(0, 0, 1000), straight(3, 0, 2000)]);
  expect(meters).toBeGreaterThan(1900);
  expect(meters).toBeLessThan(2100);
});

test("crossing a known road leaves no gap", () => {
  const [[lon]] = straight(0, 1000);
  const crossing: Position[] = [[lon, 40.49], [lon, 40.51]];
  const { lines } = buildGround([straight(0), crossing]);
  expect(lines).toHaveLength(2);
});

test("a repeat over a line of latitude where the scale changes is still a repeat", () => {
  const north = (drift: number): Position[] => [[-111.9 + drift, 40.98], [-111.9 + drift, 41.02]];
  expect(buildGround([north(0), north(5 * METER)]).meters).toBeLessThan(lengthMeters(north(0)) * 1.05);
});

test("no routes cover no ground", () => {
  expect(buildGround([])).toEqual({ lines: [], meters: 0 });
});
