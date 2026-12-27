import { expect, test } from "vitest";
import { bestName, findAreas } from "../src/areas";
import type { Track } from "../src/data";
import type { Position } from "../src/geo";

const track = (lon: number, lat: number): Track => {
  const line: Position[] = [[lon, lat], [lon + 0.1, lat + 0.1]];
  return { id: 0, name: "", sport: "running", startedAt: new Date(0), line, bounds: [lon, lat, lon + 0.1, lat + 0.1], meters: 0 };
};

test("activities near each other are one area, busiest first", () => {
  const areas = findAreas([track(-113.6, 37.1), track(-111.9, 40.5), track(-111.8, 40.6)]);
  expect(areas.map((area) => area.count)).toEqual([2, 1]);
  expect(areas[0].bounds).toEqual([-111.9, 40.5, -111.7, 40.7]);
});

test("an area takes the name of a nearby city over a closer village", () => {
  const places = [
    { name: "Hamlet", kind: "village", at: [-111.9, 40.55] as Position },
    { name: "City", kind: "city", at: [-111.9, 40.6] as Position },
  ];
  expect(bestName([-111.9, 40.5], places)).toBe("City");
  expect(bestName([-111.9, 40.54], places)).toBe("Hamlet");
  expect(bestName([-100, 40.5], places)).toBeNull();
});
