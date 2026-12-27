import type { Position } from "./geo";

/**
 * Counts how many activities pass each spot, then draws every route once,
 * labelled with that count.
 *
 * GPS never records the same path twice, so the ground is split into a grid of
 * roughly 30 m cells and each activity marks the four cells around every point.
 * An activity counts once per cell however many laps it does.
 */
const GRID = 2 ** 20;
/** Consecutive already-drawn samples to redraw anyway, so crossings don't leave gaps. */
const BRIDGE = 6;
const LEVELS = [1, 2, 3, 4, 6, 8, 11, 15, 20, 30, 45, 70, 100, 150, 250];

export type HeatFeatures = GeoJSON.FeatureCollection<GeoJSON.LineString, { count: number }>;
export type Heat = { features: HeatFeatures; max: number };

/** Open-addressed hash from cell to { count, last activity seen, drawn by }. */
class Cells {
  private capacity = 1 << 16;
  private size = 0;
  keys = new Float64Array(this.capacity).fill(-1);
  counts = new Uint16Array(this.capacity);
  last = new Int32Array(this.capacity);
  drawn = new Int32Array(this.capacity);

  slot(key: number): number {
    if (this.size * 2 > this.capacity) this.grow();
    let slot = (Math.imul(key % 0x7fffffff, 0x9e3779b1) >>> 0) & (this.capacity - 1);
    while (this.keys[slot] !== key) {
      if (this.keys[slot] === -1) {
        this.keys[slot] = key;
        this.size++;
        break;
      }
      slot = (slot + 1) & (this.capacity - 1);
    }
    return slot;
  }

  private grow() {
    const { keys, counts, last, drawn } = this;
    this.capacity *= 2;
    this.size = 0;
    this.keys = new Float64Array(this.capacity).fill(-1);
    this.counts = new Uint16Array(this.capacity);
    this.last = new Int32Array(this.capacity);
    this.drawn = new Int32Array(this.capacity);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i] === -1) continue;
      const slot = this.slot(keys[i]);
      this.counts[slot] = counts[i];
      this.last[slot] = last[i];
      this.drawn[slot] = drawn[i];
    }
  }
}

const gridX = (lon: number) => ((lon + 180) / 360) * GRID;
const gridY = (lat: number) => {
  const sin = Math.sin((lat * Math.PI) / 180);
  return (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * GRID;
};
const cellKey = (x: number, y: number) => x * GRID + y;

/** Walks a line in steps of at most half a cell, so no cell is skipped between GPS points. */
function walk(line: Position[], visit: (x: number, y: number, at: Position) => void) {
  let [x, y] = [gridX(line[0][0]), gridY(line[0][1])];
  visit(x, y, line[0]);
  for (let i = 1; i < line.length; i++) {
    const nextX = gridX(line[i][0]);
    const nextY = gridY(line[i][1]);
    const steps = Math.max(1, Math.ceil(Math.hypot(nextX - x, nextY - y) * 2));
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      const at: Position =
        step === steps
          ? line[i]
          : [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t];
      visit(x + (nextX - x) * t, y + (nextY - y) * t, at);
    }
    x = nextX;
    y = nextY;
  }
}

function forNearestCells(x: number, y: number, visit: (key: number) => void) {
  const right = Math.round(x);
  const bottom = Math.round(y);
  visit(cellKey(right - 1, bottom - 1));
  visit(cellKey(right, bottom - 1));
  visit(cellKey(right - 1, bottom));
  visit(cellKey(right, bottom));
}

const levelOf = (count: number) => LEVELS.findLast((level) => level <= count) ?? 1;

export function buildHeat(lines: Position[][]): Heat {
  const cells = new Cells();
  let max = 0;
  lines.forEach((line, index) => {
    const id = index + 1;
    let marked = -1;
    walk(line, (x, y) => {
      const corner = cellKey(Math.round(x), Math.round(y));
      if (corner === marked) return;
      marked = corner;
      forNearestCells(x, y, (key) => {
        const slot = cells.slot(key);
        if (cells.last[slot] === id) return;
        cells.last[slot] = id;
        cells.counts[slot]++;
      });
    });
  });

  const features: HeatFeatures["features"] = [];
  lines.forEach((line, index) => {
    const id = index + 1;
    let run: Position[] = [];
    let level = 0;
    let previous: Position | null = null;
    let skipped: { at: Position; level: number }[] = [];
    let skipping = false;
    let marked = -1;

    const finish = () => {
      if (run.length > 1) {
        features.push({
          type: "Feature",
          properties: { count: level },
          geometry: { type: "LineString", coordinates: run },
        });
      }
      run = [];
    };
    const extend = (at: Position, nextLevel: number) => {
      if (nextLevel !== level || !run.length) {
        finish();
        level = nextLevel;
        if (previous) run.push(previous);
      }
      run.push(at);
      previous = at;
    };

    walk(line, (x, y, at) => {
      const slot = cells.slot(cellKey(Math.floor(x), Math.floor(y)));
      const count = cells.counts[slot];
      if (count > max) max = count;
      const alreadyDrawn = cells.drawn[slot] !== 0 && cells.drawn[slot] !== id;
      if (alreadyDrawn) {
        skipped.push({ at, level: levelOf(count) });
        if (skipped.length > BRIDGE) {
          if (!skipping) {
            // Reach onto the line already there, then stop.
            for (const sample of skipped.slice(0, 2)) extend(sample.at, sample.level);
            finish();
          }
          skipping = true;
          skipped.shift();
        }
        return;
      }
      if (skipping) previous = null;
      // A short overlap, or the approach to fresh ground: draw it so lines meet.
      for (const sample of skipped) extend(sample.at, sample.level);
      skipped = [];
      skipping = false;
      extend(at, levelOf(count));
      const corner = cellKey(Math.round(x), Math.round(y));
      if (corner === marked) return;
      marked = corner;
      forNearestCells(x, y, (key) => {
        const near = cells.slot(key);
        if (cells.drawn[near] === 0) cells.drawn[near] = id;
      });
    });
    if (!skipping) for (const sample of skipped) extend(sample.at, sample.level);
    finish();
  });

  return { features: { type: "FeatureCollection", features }, max };
}
