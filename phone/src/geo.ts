export type Position = [number, number];
export type Bounds = [west: number, south: number, east: number, north: number];

const EARTH_RADIUS = 6371008.8;
const RADIANS = Math.PI / 180;

export function distanceMeters(a: Position, b: Position): number {
  const dLat = (b[1] - a[1]) * RADIANS;
  const dLon = (b[0] - a[0]) * RADIANS;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RADIANS) * Math.cos(b[1] * RADIANS) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function lengthMeters(line: Position[]): number {
  let total = 0;
  for (let i = 1; i < line.length; i++) total += distanceMeters(line[i - 1], line[i]);
  return total;
}

export function boundsOf(lines: Position[][]): Bounds | null {
  const bounds: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const line of lines) {
    for (const [lon, lat] of line) {
      if (lon < bounds[0]) bounds[0] = lon;
      if (lat < bounds[1]) bounds[1] = lat;
      if (lon > bounds[2]) bounds[2] = lon;
      if (lat > bounds[3]) bounds[3] = lat;
    }
  }
  return bounds[0] === Infinity ? null : bounds;
}

/** Shortest distance from a point to a line, on a flat local plane. Fine at tap scale. */
export function distanceToLineMeters(point: Position, line: Position[]): number {
  const metersPerLat = EARTH_RADIUS * RADIANS;
  const metersPerLon = metersPerLat * Math.cos(point[1] * RADIANS);
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const ax = (line[i - 1][0] - point[0]) * metersPerLon;
    const ay = (line[i - 1][1] - point[1]) * metersPerLat;
    const dx = (line[i][0] - point[0]) * metersPerLon - ax;
    const dy = (line[i][1] - point[1]) * metersPerLat - ay;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSquared)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

export const miles = (meters: number) => meters / 1609.344;

export function formatMiles(meters: number): string {
  const value = miles(meters);
  return value.toLocaleString("en-US", { maximumFractionDigits: value < 100 ? 1 : 0 });
}
