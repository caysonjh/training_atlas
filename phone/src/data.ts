import { boundsOf, distanceToLineMeters, lengthMeters, type Bounds, type Position } from "./geo";

/** One activity's whole route. */
export type Track = {
  id: number;
  name: string;
  sport: string;
  startedAt: Date;
  line: Position[];
  bounds: Bounds;
  meters: number;
};

/** Ground an activity was the first to cover in its sport. */
export type NewGround = { sport: string; startedAt: Date; lines: Position[][]; meters: number };

export type Atlas = { generatedAt: Date | null; tracks: Track[]; ground: NewGround[]; years: number[] };

export type Filters = { sports: Set<string>; year: number | null };

type Properties = { activity_id: number; name: string; atlas_type: string; started_at: string };
export type AtlasFile = {
  generated_at?: string;
  heatmap: GeoJSON.FeatureCollection<GeoJSON.LineString, Properties>;
  coverage: GeoJSON.FeatureCollection<GeoJSON.MultiLineString, Properties>;
};

/** The database stores UTC without saying so; a bare string would be read as local time. */
export function parseUtc(value: string): Date {
  return new Date(/(Z|[+-]\d\d:?\d\d)$/.test(value) ? value : `${value}Z`);
}

export function readAtlas(file: AtlasFile): Atlas {
  const tracks = file.heatmap.features
    .filter((feature) => feature.geometry.coordinates.length > 1)
    .map(({ properties, geometry }): Track => {
      const line = geometry.coordinates as Position[];
      return {
        id: properties.activity_id,
        name: properties.name,
        sport: properties.atlas_type,
        startedAt: parseUtc(properties.started_at),
        line,
        bounds: boundsOf([line])!,
        meters: lengthMeters(line),
      };
    })
    .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  const ground = file.coverage.features.map(({ properties, geometry }): NewGround => {
    const lines = geometry.coordinates as Position[][];
    return {
      sport: properties.atlas_type,
      startedAt: parseUtc(properties.started_at),
      lines,
      meters: lines.reduce((sum, line) => sum + lengthMeters(line), 0),
    };
  });
  const years = [...new Set([...tracks, ...ground].map((item) => item.startedAt.getFullYear()))].sort((a, b) => b - a);
  return { generatedAt: file.generated_at ? parseUtc(file.generated_at) : null, tracks, ground, years };
}

export function matches(item: { sport: string; startedAt: Date }, filters: Filters): boolean {
  return filters.sports.has(item.sport) && (filters.year === null || item.startedAt.getFullYear() === filters.year);
}

/** Activities passing within `radius` metres of a point, newest first. */
export function tracksNear(tracks: Track[], point: Position, radius: number): Track[] {
  const latMargin = radius / 111_000;
  const lonMargin = latMargin / Math.max(0.05, Math.cos((point[1] * Math.PI) / 180));
  return tracks
    .filter(
      ({ bounds, line }) =>
        point[0] >= bounds[0] - lonMargin &&
        point[0] <= bounds[2] + lonMargin &&
        point[1] >= bounds[1] - latMargin &&
        point[1] <= bounds[3] + latMargin &&
        distanceToLineMeters(point, line) <= radius,
    )
    .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
}

/** Where to open the map: around the most recent activity, not a whole continent. */
export function openingBounds(tracks: Track[]): Bounds | null {
  if (!tracks.length) return null;
  const latest = tracks.reduce((a, b) => (a.startedAt > b.startedAt ? a : b));
  const near = tracks.filter(
    ({ bounds }) => Math.abs(bounds[0] - latest.bounds[0]) < 0.25 && Math.abs(bounds[1] - latest.bounds[1]) < 0.25,
  );
  return boundsOf(near.map((track) => track.line));
}
