import maplibregl, { type GeoJSONSource, type LayerSpecification, type LineLayerSpecification, type Map, type StyleSpecification } from "maplibre-gl";
import { frameTilted, type Frame } from "./frame";
import type { Bounds, Position } from "./geo";
import type { HeatFeatures } from "./heat";
import { SPORTS } from "./sports";
import { repaired } from "./terrain";

export type Mode = "atlas" | "heat";

export const MIN_EXAGGERATION = 1;
export const MAX_EXAGGERATION = 6;

const DEMO = import.meta.env.VITE_DEMO === "1";
const TERRAIN_TILES = DEMO
  ? new URL("./demo/dem/", document.baseURI).href + "{z}/{x}/{y}.png"
  : repaired("https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png");
const TERRAIN_CREDIT = '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Terrain: Mapzen</a>';

const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

/** Heat ramp by times covered. The legend in the dock is drawn from the same stops. */
export const HEAT_COLORS = ["#8f7ad6", "#d4699f", "#f28a68", "#fdb472", "#fdf3c0"];

function dem(): StyleSpecification["sources"][string] {
  return {
    type: "raster-dem",
    tiles: [TERRAIN_TILES],
    encoding: "terrarium",
    tileSize: 256,
    maxzoom: DEMO ? 12 : 13,
    attribution: TERRAIN_CREDIT,
    ...(DEMO ? { bounds: [-112.15, 40.3, -111.45, 40.75] as Bounds, minzoom: 8 } : {}),
  };
}

function baseStyle(): StyleSpecification {
  return {
    version: 8,
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sources: {
      // MapLibre asks for shading and 3D ground to use separate sources.
      relief: dem(),
      ground: dem(),
      // Roads, trails, water and names. Free and keyless: https://openfreemap.org
      ...(DEMO ? {} : { places: { type: "vector", url: "https://tiles.openfreemap.org/planet" } as const }),
      coverage: { type: "geojson", data: EMPTY },
      heat: { type: "geojson", data: EMPTY },
      route: { type: "geojson", data: EMPTY },
    },
    layers: [
      { id: "paper", type: "background", paint: { "background-color": "#dfe8d2" } },
      {
        id: "land-atlas",
        type: "color-relief",
        source: "relief",
        paint: {
          // Atlas plate tints: green lowland, buff upland, near-white summits.
          "color-relief-color": [
            "interpolate", ["linear"], ["elevation"],
            0, "#cfe0b8", 400, "#d9e5c0", 1200, "#e6e6c4",
            1800, "#ecdfbd", 2500, "#e8d6bd", 3200, "#f1ebe2", 4000, "#ffffff",
          ],
        },
      },
      {
        id: "land-heat",
        type: "color-relief",
        source: "relief",
        paint: {
          "color-relief-color": [
            "interpolate", ["linear"], ["elevation"],
            0, "#14283a", 1500, "#1c3245", 2800, "#29404f", 4000, "#3b5260",
          ],
        },
      },
      {
        id: "shade-atlas",
        type: "hillshade",
        source: "relief",
        paint: {
          "hillshade-method": "igor",
          "hillshade-exaggeration": 0.62,
          "hillshade-shadow-color": "#4b5a5e",
          "hillshade-highlight-color": "#fffdf2",
          "hillshade-accent-color": "#6b7a63",
        },
      },
      {
        id: "shade-heat",
        type: "hillshade",
        source: "relief",
        paint: {
          "hillshade-method": "igor",
          "hillshade-exaggeration": 0.6,
          "hillshade-shadow-color": "#050d15",
          "hillshade-highlight-color": "#5b7687",
          "hillshade-accent-color": "#0b1722",
        },
      },
      ...(DEMO ? [] : [...ways("atlas"), ...ways("heat")]),
      {
        id: "coverage-edge",
        type: "line",
        source: "coverage",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#ffffff", "line-opacity": 0.85, "line-width": lineWidth(2) },
      },
      {
        id: "coverage",
        type: "line",
        source: "coverage",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": [
            "match", ["get", "sport"],
            ...SPORTS.flatMap((sport) => [sport.key, sport.color]),
            "#1b2a22",
          ] as unknown as maplibregl.ExpressionSpecification,
          "line-width": lineWidth(0),
        },
      },
      {
        id: "heat-glow",
        type: "line",
        source: "heat",
        layout: { "line-join": "round", "line-cap": "round", "line-sort-key": ["get", "count"] },
        paint: { "line-color": heatColor(2), "line-width": lineWidth(6), "line-blur": 6, "line-opacity": 0.4 },
      },
      {
        id: "heat",
        type: "line",
        source: "heat",
        layout: { "line-join": "round", "line-cap": "round", "line-sort-key": ["get", "count"] },
        paint: { "line-color": heatColor(2), "line-width": lineWidth(0) },
      },
      {
        id: "route-edge",
        type: "line",
        source: "route",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#ffffff", "line-width": lineWidth(6) },
      },
      {
        id: "route",
        type: "line",
        source: "route",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#14332a", "line-width": lineWidth(2.5) },
      },
      ...(DEMO ? [] : [...names("atlas"), ...names("heat")]),
    ],
    sky: SKY.atlas,
  };
}

type Ink = { water: string; road: string; street: string; trail: string; name: string; halo: string };
const INK: Record<Mode, Ink> = {
  atlas: { water: "#a9cfdc", road: "#fffdf6", street: "#fffdf6", trail: "#8a6a4a", name: "#2c4038", halo: "#f3f5e8" },
  heat: { water: "#0b1826", road: "#48627a", street: "#334b60", trail: "#5b7386", name: "#c6d5dc", halo: "#14283a" },
};

/** Water, roads and trails, drawn under your own routes. */
function ways(mode: Mode): LayerSpecification[] {
  const ink = INK[mode];
  const line = (id: string, minzoom: number, classes: string[], paint: LineLayerSpecification["paint"]): LayerSpecification => ({
    id: `${id}-${mode}`,
    type: "line",
    source: "places",
    "source-layer": "transportation",
    minzoom,
    filter: ["match", ["get", "class"], classes, true, false],
    layout: { "line-join": "round", "line-cap": "round" },
    paint,
  });
  return [
    { id: `lake-${mode}`, type: "fill", source: "places", "source-layer": "water", paint: { "fill-color": ink.water } },
    {
      id: `river-${mode}`, type: "line", source: "places", "source-layer": "waterway", minzoom: 9,
      paint: { "line-color": ink.water, "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.6, 15, 3] },
    },
    line("trail", 11.5, ["path", "track"], {
      "line-color": ink.trail, "line-opacity": 0.75, "line-dasharray": [2.5, 1.8],
      "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.7, 16, 1.6],
    }),
    line("street", 12, ["minor", "service", "tertiary"], {
      "line-color": ink.street, "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.6, 16, 5],
    }),
    line("road", 6, ["motorway", "trunk", "primary", "secondary"], {
      "line-color": ink.road, "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.5, 11, 1.8, 16, 8],
    }),
  ];
}

/** Names stay upright in 3D because they are drawn over the ground, not on it. */
function names(mode: Mode): LayerSpecification[] {
  const ink = INK[mode];
  const paint = { "text-color": ink.name, "text-halo-color": ink.halo, "text-halo-width": 1.6 };
  const name: maplibregl.ExpressionSpecification = ["coalesce", ["get", "name:en"], ["get", "name"]];
  return [
    {
      id: `way-name-${mode}`, type: "symbol", source: "places", "source-layer": "transportation_name", minzoom: 13,
      layout: { "symbol-placement": "line", "text-field": name, "text-font": ["Noto Sans Regular"], "text-size": 12 },
      paint,
    },
    {
      id: `peak-${mode}`, type: "symbol", source: "places", "source-layer": "mountain_peak", minzoom: 10.5,
      filter: ["has", "name"],
      layout: {
        "text-field": ["concat", name, ["case", ["has", "ele_ft"], ["concat", "\n", ["number-format", ["get", "ele_ft"], {}], " ft"], ""]],
        "text-font": ["Noto Sans Italic"], "text-size": 12, "symbol-sort-key": ["get", "rank"],
      },
      paint,
    },
    {
      id: `town-${mode}`, type: "symbol", source: "places", "source-layer": "place",
      filter: ["match", ["get", "class"], ["city", "town", "village"], true, false],
      layout: {
        "text-field": name,
        "text-font": ["Noto Sans Bold"],
        "text-size": ["match", ["get", "class"], "city", 16, "town", 14, 12],
        "text-max-width": 7,
        "symbol-sort-key": ["get", "rank"],
      },
      paint,
    },
  ];
}

const SKY: Record<Mode, NonNullable<StyleSpecification["sky"]>> = {
  atlas: { "sky-color": "#a9cbd6", "horizon-color": "#eef3e6", "fog-color": "#e6ecdc", "fog-ground-blend": 0.7, "horizon-fog-blend": 0.6, "sky-horizon-blend": 0.7 },
  heat: { "sky-color": "#0a1622", "horizon-color": "#2c4557", "fog-color": "#182b3b", "fog-ground-blend": 0.7, "horizon-fog-blend": 0.6, "sky-horizon-blend": 0.7 },
};

function lineWidth(extra: number): maplibregl.ExpressionSpecification {
  return ["interpolate", ["linear"], ["zoom"], 6, 1.2 + extra * 0.4, 11, 2.2 + extra * 0.7, 15, 4 + extra];
}

/** Spread the ramp over the counts actually present, by ratio: 1 to 2 matters more than 30 to 31. */
function heatColor(max: number): maplibregl.ExpressionSpecification {
  const top = Math.log(Math.max(2, max));
  return [
    "interpolate", ["linear"], ["ln", ["get", "count"]],
    ...HEAT_COLORS.flatMap((color, index) => [(top * index) / (HEAT_COLORS.length - 1), color]),
  ] as unknown as maplibregl.ExpressionSpecification;
}

export function createMap(container: HTMLElement): Map {
  const map = new maplibregl.Map({
    container,
    style: baseStyle(),
    center: DEMO ? [-111.82, 40.52] : [-111.9, 39.5],
    zoom: DEMO ? 11 : 5,
    maxPitch: 75,
    maxZoom: DEMO ? 14 : 18,
    ...(DEMO ? { minZoom: 9 } : {}),
    attributionControl: false,
    // Rotating by accident while pinching is the usual way to get lost on a phone map.
    rollEnabled: false,
    canvasContextAttributes: { antialias: true },
  });
  map.addControl(new maplibregl.AttributionControl({ compact: true }), "top-left");
  // The credits open by themselves; fold them behind their button once they have been seen.
  setTimeout(() => {
    const credits = container.querySelector(".maplibregl-ctrl-attrib");
    credits?.classList.remove("maplibregl-compact-show");
    credits?.removeAttribute("open");
  }, 5000);
  map.touchZoomRotate.setZoomRate(1.2);
  return map;
}

export function showMode(map: Map, mode: Mode) {
  for (const layer of map.getStyle().layers) {
    const owner = /^(coverage|.*-atlas$)/.test(layer.id) ? "atlas" : /^heat|-heat$/.test(layer.id) ? "heat" : null;
    if (owner) map.setLayoutProperty(layer.id, "visibility", owner === mode ? "visible" : "none");
  }
  map.setPaintProperty("paper", "background-color", mode === "atlas" ? "#dfe8d2" : "#14283a");
  map.setPaintProperty("route", "line-color", mode === "atlas" ? "#14332a" : "#2fd3e0");
  map.setPaintProperty("route-edge", "line-color", mode === "atlas" ? "#ffffff" : "#0a1622");
  map.setSky(SKY[mode]);
}

export function showCoverage(map: Map, ground: { sport: string; lines: Position[][] }[]) {
  map.getSource<GeoJSONSource>("coverage")?.setData({
    type: "FeatureCollection",
    features: ground.map(({ sport, lines }) => ({
      type: "Feature",
      properties: { sport },
      geometry: { type: "MultiLineString", coordinates: lines },
    })),
  });
}

export function showHeat(map: Map, features: HeatFeatures, max: number) {
  map.getSource<GeoJSONSource>("heat")?.setData(features);
  for (const layer of ["heat", "heat-glow"]) map.setPaintProperty(layer, "line-color", heatColor(max));
}

export function showRoute(map: Map, line: Position[] | null) {
  map
    .getSource<GeoJSONSource>("route")
    ?.setData(line ? { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: line } } : EMPTY);
}

export function setThreeD(map: Map, on: boolean, exaggeration: number) {
  map.setTerrain(on ? { source: "ground", exaggeration } : null);
  move(map, { pitch: on ? 62 : 0, ...(on ? {} : { bearing: 0 }) }, 900);
}

/**
 * Changes the terrain height in place. Calling setTerrain for every step of the
 * slider would rebuild the 3D ground each time and make dragging stutter.
 */
export function setExaggeration(map: Map, exaggeration: number) {
  const { terrain } = map;
  if (!terrain) return;
  terrain.exaggeration = exaggeration;
  terrain.options.exaggeration = exaggeration;
  map.triggerRepaint();
}

/** Real ground heights, in metres, along a line across the middle of the screen. */
export function ridgeAcross(map: Map, exaggeration: number, samples = 48): number[] | null {
  if (!map.terrain) return null;
  const center = map.getCenter();
  const metersPerPixel = (40_075_016 * Math.cos((center.lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
  const halfWidth = (map.getContainer().clientWidth / 2) * metersPerPixel;
  const bearing = (map.getBearing() * Math.PI) / 180;
  const heights: number[] = [];
  for (let i = 0; i < samples; i++) {
    const offset = ((i / (samples - 1)) * 2 - 1) * halfWidth;
    const lng = center.lng + (offset * Math.cos(bearing)) / (111_320 * Math.cos((center.lat * Math.PI) / 180));
    const lat = center.lat - (offset * Math.sin(bearing)) / 110_540;
    heights.push((map.queryTerrainElevation([lng, lat]) ?? 0) / exaggeration);
  }
  return heights;
}

/**
 * Every camera move the app makes goes through here. A second move (the dock
 * changing height, say) would otherwise stop the first one halfway, so whatever
 * is unfinished is carried into it.
 */
const unfinished = new WeakMap<Map, maplibregl.EaseToOptions>();

export function move(map: Map, options: maplibregl.EaseToOptions, duration: number) {
  const target = { ...unfinished.get(map), ...options };
  const time = motion(duration);
  map.easeTo({ ...target, duration: time });
  // MapLibre 5.24 holds the camera at its old ground height from here on, even
  // once the move ends, which leaves mountains far too high on screen. Letting
  // go keeps the centre on the ground, frame by frame, as terrain loads.
  map._elevationFreeze = false;
  if (!time) return;
  unfinished.set(map, target);
  map.once("moveend", () => {
    if (unfinished.get(map) === target) unfinished.delete(map);
  });
}

/** Keeps the middle of the map in the part of the screen the dock leaves free. */
export function reserveDock(map: Map, dockHeight: number, animate: boolean) {
  const bottom = Math.round(Math.min(dockHeight, map.getContainer().clientHeight * 0.6));
  if (map.getPadding().bottom === bottom) return;
  move(map, { padding: { top: 0, left: 0, right: 0, bottom } }, animate ? 350 : 0);
}

export function fit(map: Map, bounds: Bounds, animate = true) {
  // Added to the space already reserved for the dock. The right side clears the round buttons.
  const padding = { top: 60, left: 24, right: 76, bottom: 24 };
  const pitch = unfinished.get(map)?.pitch ?? map.getPitch();
  if (pitch > 1) return move(map, tiltedCamera(map, bounds, padding, pitch), animate ? 1100 : 0);
  const camera = map.cameraForBounds(bounds, { padding, maxZoom: 14, bearing: map.getBearing() });
  if (camera) move(map, { center: camera.center, zoom: camera.zoom }, animate ? 1100 : 0);
}

/** MapLibre frames bounds as if seen from straight above, which leaves them small on a tilted map. */
function tiltedCamera(map: Map, bounds: Bounds, padding: Frame, pitch: number) {
  const a = maplibregl.MercatorCoordinate.fromLngLat([bounds[0], bounds[1]]);
  const b = maplibregl.MercatorCoordinate.fromLngLat([bounds[2], bounds[3]]);
  const bearing = (map.getBearing() * Math.PI) / 180;
  const [cos, sin] = [Math.cos(bearing), Math.sin(bearing)];
  const [width, height] = [Math.abs(b.x - a.x), Math.abs(b.y - a.y)];
  const { clientWidth, clientHeight } = map.getContainer();
  const dock = (unfinished.get(map)?.padding as { bottom?: number } | undefined)?.bottom ?? map.getPadding().bottom ?? 0;
  const free = clientHeight - dock;
  const frame = {
    left: clientWidth / 2 - padding.left,
    right: clientWidth / 2 - padding.right,
    top: free / 2 - padding.top,
    bottom: free / 2 - padding.bottom,
  };
  const framed = frameTilted(
    Math.max(width * Math.abs(cos) + height * Math.abs(sin), 1e-9),
    Math.max(width * Math.abs(sin) + height * Math.abs(cos), 1e-9),
    frame,
    pitch,
    clientHeight / 2 / Math.tan((map.getVerticalFieldOfView() * Math.PI) / 360),
  );
  const zoom = Math.min(Math.log2(framed.scale / 512), 14);
  // Keeps the offset the same on screen when a short route is held back from filling it.
  const held = framed.scale / (512 * 2 ** zoom);
  const [x, y] = [framed.x * held, framed.y * held];
  // Turn the offset from the screen's directions to the map's, where y points south.
  const center = new maplibregl.MercatorCoordinate(
    (a.x + b.x) / 2 + x * cos + y * sin,
    (a.y + b.y) / 2 + x * sin - y * cos,
  ).toLngLat();
  return { center, zoom };
}

const motion = (duration: number) => (matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : duration);
