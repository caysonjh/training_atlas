import { VectorTile } from "@mapbox/vector-tile";
import Pbf from "pbf";
import type { Track } from "./data";
import { distanceMeters, type Bounds, type Position } from "./geo";

/** Somewhere you train: activities that start within a drive of each other. */
export type Area = { center: Position; count: number; bounds: Bounds };

const REACH_METERS = 40_000;
const MOST_AREAS = 8;
const TILES = "https://tiles.openfreemap.org/planet";
const ZOOM = 8;
const SAVED = "atlas-places";

/** The places trained in most, busiest first. */
export function findAreas(tracks: Track[]): Area[] {
  const areas: Area[] = [];
  for (const { line, bounds } of tracks) {
    const start = line[0];
    const area = areas.find(({ center }) => distanceMeters(center, start) < REACH_METERS);
    if (!area) {
      areas.push({ center: start, count: 1, bounds: [...bounds] });
      continue;
    }
    area.count++;
    area.center = [
      area.center[0] + (start[0] - area.center[0]) / area.count,
      area.center[1] + (start[1] - area.center[1]) / area.count,
    ];
    area.bounds = [
      Math.min(area.bounds[0], bounds[0]),
      Math.min(area.bounds[1], bounds[1]),
      Math.max(area.bounds[2], bounds[2]),
      Math.max(area.bounds[3], bounds[3]),
    ];
  }
  return areas.sort((a, b) => b.count - a.count).slice(0, MOST_AREAS);
}

type Place = { name: string; kind: string; at: Position };

/** The name people would use for a spot: a city counts from further away than a village. */
export function bestName(center: Position, places: Place[]): string | null {
  const pull: Record<string, number> = { city: 3, town: 1.5, village: 1 };
  let best: { name: string; score: number } | null = null;
  for (const { name, kind, at } of places) {
    if (!pull[kind]) continue;
    const score = distanceMeters(center, at) / pull[kind];
    if (score < REACH_METERS && (!best || score < best.score)) best = { name, score };
  }
  return best?.name ?? null;
}

/** Looks up a name in the same map tiles the background uses, once per place. */
export async function nameArea({ center }: Area): Promise<string | null> {
  const size = 2 ** ZOOM;
  const x = Math.floor(((center[0] + 180) / 360) * size);
  const y = Math.floor((0.5 - Math.asinh(Math.tan((center[1] * Math.PI) / 180)) / (2 * Math.PI)) * size);
  const spot = center.map((value) => value.toFixed(1)).join();
  const saved = readSaved();
  if (saved[spot]) return saved[spot];
  try {
    const { tiles } = (await (await fetch(TILES)).json()) as { tiles: string[] };
    const response = await fetch(tiles[0].replace("{z}", `${ZOOM}`).replace("{x}", `${x}`).replace("{y}", `${y}`));
    if (!response.ok) return null;
    const layer = new VectorTile(new Pbf(new Uint8Array(await response.arrayBuffer()))).layers.place;
    const places = Array.from({ length: layer?.length ?? 0 }, (_, i): Place => {
      const feature = layer.feature(i);
      const { geometry } = feature.toGeoJSON(x, y, ZOOM);
      return {
        name: String(feature.properties["name:en"] ?? feature.properties.name ?? ""),
        kind: String(feature.properties.class),
        at: (geometry as GeoJSON.Point).coordinates as Position,
      };
    });
    const name = bestName(center, places.filter((place) => place.name));
    if (name) localStorage.setItem(SAVED, JSON.stringify({ ...readSaved(), [spot]: name }));
    return name;
  } catch {
    return null;
  }
}

function readSaved(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(SAVED) ?? "{}");
  } catch {
    return {};
  }
}

export function forgetAreaNames() {
  try {
    localStorage.removeItem(SAVED);
  } catch {
    // Storage is blocked, so nothing was saved.
  }
}
