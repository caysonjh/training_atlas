import { expect, test } from "vitest";
import { findBadHeights, readPng, repairTile, writePng } from "../src/terrain";

const WIDTH = 256;
/** A hillside climbing 40 m per pixel, about 18 degrees at this zoom. */
const hillside = () => Float32Array.from({ length: WIDTH * WIDTH }, (_, i) => 900 + (i % WIDTH) * 40);
const at = (row: number, column: number) => row * WIDTH + column;

function tile(heights: Float32Array) {
  const rgb = new Uint8Array(heights.length * 3);
  heights.forEach((meters, i) => {
    const value = Math.round((meters + 32768) * 256);
    rgb.set([value >> 16, (value >> 8) & 255, value & 255], i * 3);
  });
  return writePng({ width: WIDTH, height: WIDTH, rgb });
}

test("a spike and a pit are filled in from the ground around them", () => {
  const heights = hillside();
  for (const [row, column] of [[100, 50], [100, 51], [101, 50], [101, 51], [102, 51]]) heights[at(row, column)] = 5194;
  heights[at(0, 200)] = -13981;
  const fixes = findBadHeights(heights, WIDTH, 122);
  expect(fixes.size).toBe(6);
  expect(Math.abs(fixes.get(at(101, 51))! - hillside()[at(101, 51)])).toBeLessThan(150);
  expect(Math.abs(fixes.get(at(0, 200))! - hillside()[at(0, 200)])).toBeLessThan(150);
});

test("a tall cliff keeps its edge", () => {
  const cliff = Float32Array.from({ length: WIDTH * WIDTH }, (_, i) => (i % WIDTH < 128 ? 1200 : 2100));
  expect(findBadHeights(cliff, WIDTH, 15).size).toBe(0);
});

test("a good tile is passed along untouched", async () => {
  const png = await tile(hillside());
  expect(await repairTile(png, 10, 397)).toBe(png);
});

test("a repaired tile only changes where it was wrong", async () => {
  const heights = hillside();
  heights[at(100, 50)] = 5194;
  const before = (await readPng(await tile(heights))).rgb;
  const after = (await readPng(await repairTile(await tile(heights), 10, 397))).rgb;
  const changed = new Set<number>();
  before.forEach((byte, i) => byte !== after[i] && changed.add(Math.floor(i / 3)));
  expect([...changed]).toEqual([at(100, 50)]);
});
