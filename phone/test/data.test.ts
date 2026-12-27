import { expect, test } from "vitest";
import { matches, openingBounds, parseUtc, readAtlas, tracksNear, type AtlasFile } from "../src/data";

const feature = (id: number, sport: string, startedAt: string, coordinates: number[][]) => ({
  type: "Feature" as const,
  properties: { activity_id: id, name: `Activity ${id}`, atlas_type: sport, started_at: startedAt },
  geometry: { type: "LineString" as const, coordinates },
});
const file: AtlasFile = {
  heatmap: {
    type: "FeatureCollection",
    features: [
      feature(1, "running", "2025-06-01T14:00:00", [[-111.9, 40.5], [-111.88, 40.5]]),
      feature(2, "running", "2026-06-01T14:00:00", [[-111.9, 40.5], [-111.88, 40.5]]),
      feature(3, "road_cycling", "2024-06-01T14:00:00", [[-117.8, 33.6], [-117.7, 33.6]]),
    ],
  },
  coverage: { type: "FeatureCollection", features: [] },
};

test("times without a zone are read as UTC", () => {
  expect(parseUtc("2026-06-01T14:00:00").toISOString()).toBe("2026-06-01T14:00:00.000Z");
  expect(parseUtc("2026-06-01T14:00:00Z").toISOString()).toBe("2026-06-01T14:00:00.000Z");
});

test("filters by sport and year", () => {
  const { tracks, years } = readAtlas(file);
  expect(years).toEqual([2026, 2025, 2024]);
  const ids = (sports: string[], year: number | null) => tracks.filter((t) => matches(t, { sports: new Set(sports), year })).map((t) => t.id);
  expect(ids(["running"], null)).toEqual([1, 2]);
  expect(ids(["running", "road_cycling"], 2024)).toEqual([3]);
  expect(ids([], null)).toEqual([]);
});

test("a tap finds the activities passing there, newest first", () => {
  const { tracks } = readAtlas(file);
  // Between two recorded points, about 11 m off the line.
  expect(tracksNear(tracks, [-111.89, 40.5001], 25).map((t) => t.id)).toEqual([2, 1]);
  expect(tracksNear(tracks, [-111.89, 40.51], 25)).toEqual([]);
});

test("opens on the latest area rather than every place ever visited", () => {
  expect(openingBounds(readAtlas(file).tracks)).toEqual([-111.9, 40.5, -111.88, 40.5]);
  expect(openingBounds([])).toBeNull();
});
