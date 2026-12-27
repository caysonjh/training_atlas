import type { Position } from "./geo";

/**
 * Works out how much different ground a set of routes covers, and draws each
 * piece once.
 *
 * GPS never records the same road twice in the same place, so ground counts as
 * already covered when an earlier route passed within REACH of it. Routes are
 * walked in even steps, and only the steps on new ground are remembered.
 */
const REACH = 20;
const STEP = 10;
/** How far along a route, in steps, before it can meet itself: laps count once, a sharp bend is not a lap. */
const LAG = 10;
/** Runs shorter than this many steps are a crossing or a GPS wobble, not a change of road. */
const SHORT = 6;
/** Steps a drawn piece reaches into covered ground, so that lines meet. */
const JOIN = 2;

export type Piece = { lines: Position[][]; meters: number };

const METERS_PER_LAT = 110_574;
const CELLS_PER_ROW = 2 ** 22;

/** Points on covered ground, in a hash of REACH-sized cells. */
class Covered {
  private slots = 1 << 14;
  private used = 0;
  private keys = new Float64Array(this.slots).fill(-1);
  private heads = new Int32Array(this.slots);
  private xs: number[] = [];
  private ys: number[] = [];
  private next: number[] = [];

  private slot(key: number): number {
    let slot = (Math.imul(key % 0x7fffffff, 0x9e3779b1) >>> 0) & (this.slots - 1);
    while (this.keys[slot] !== key && this.keys[slot] !== -1) slot = (slot + 1) & (this.slots - 1);
    return slot;
  }

  private grow() {
    const { keys, heads } = this;
    this.slots *= 2;
    this.keys = new Float64Array(this.slots).fill(-1);
    this.heads = new Int32Array(this.slots);
    keys.forEach((key, i) => {
      if (key === -1) return;
      const slot = this.slot(key);
      this.keys[slot] = key;
      this.heads[slot] = heads[i];
    });
  }

  add(x: number, y: number) {
    if (this.used * 2 > this.slots) this.grow();
    const key = Math.floor(y / REACH) * CELLS_PER_ROW + Math.floor(x / REACH);
    const slot = this.slot(key);
    const isNew = this.keys[slot] === -1;
    if (isNew) {
      this.keys[slot] = key;
      this.used++;
    }
    this.next.push(isNew ? -1 : this.heads[slot]);
    this.heads[slot] = this.xs.length;
    this.xs.push(x);
    this.ys.push(y);
  }

  private inCell(column: number, row: number, x: number, y: number): boolean {
    const slot = this.slot(row * CELLS_PER_ROW + column);
    if (this.keys[slot] === -1) return false;
    for (let i = this.heads[slot]; i !== -1; i = this.next[i]) {
      if ((this.xs[i] - x) ** 2 + (this.ys[i] - y) ** 2 <= REACH ** 2) return true;
    }
    return false;
  }

  near(x: number, y: number): boolean {
    const column = Math.floor(x / REACH);
    const row = Math.floor(y / REACH);
    // Repeats are usually in the same cell, so look there first.
    if (this.inCell(column, row, x, y)) return true;
    for (let r = row - 1; r <= row + 1; r++) {
      for (let c = column - 1; c <= column + 1; c++) {
        if ((r !== row || c !== column) && this.inCell(c, r, x, y)) return true;
      }
    }
    return false;
  }
}

/** Metres from the 180th meridian and the south pole. Scale is set per degree of latitude, so nearby routes agree. */
function flat([lon, lat]: Position): [x: number, y: number] {
  const band = Math.floor(lat) + 0.5;
  return [(lon + 180) * 111_320 * Math.cos((band * Math.PI) / 180), (lat + 90) * METERS_PER_LAT];
}

/** Turns every run of `value` shorter than SHORT into its opposite. Runs at either end are left alone. */
function dropShortRuns(flags: Uint8Array, value: 0 | 1) {
  let start = 0;
  for (let i = 1; i <= flags.length; i++) {
    if (i < flags.length && flags[i] === flags[start]) continue;
    if (flags[start] === value && start > 0 && i < flags.length && i - start < SHORT) flags.fill(value ? 0 : 1, start, i);
    start = i;
  }
}

/** Adds one route to the covered ground and returns the pieces that were new. */
function cover(line: Position[], covered: Covered): Piece {
  // Each step is a place along the line: which segment, and how far into it.
  const at: number[] = [];
  const xs: number[] = [];
  const ys: number[] = [];
  let carried = 0;
  let from = flat(line[0]);
  for (let i = 1; i < line.length; i++) {
    const cos = Math.cos((line[i][1] * Math.PI) / 180) * 111_320;
    const length = Math.hypot((line[i][0] - line[i - 1][0]) * cos, (line[i][1] - line[i - 1][1]) * METERS_PER_LAT);
    const to = flat(line[i]);
    let along = carried;
    for (; along < length; along += STEP) {
      const t = along / length;
      at.push(i - 1 + t);
      // Between two bands of latitude the scale jumps, so place each step by its own.
      const [x, y] =
        Math.floor(line[i][1]) === Math.floor(line[i - 1][1])
          ? [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]
          : flat(pointAt(line, i - 1 + t));
      xs.push(x);
      ys.push(y);
    }
    carried = along - length;
    from = to;
  }

  const fresh = new Uint8Array(at.length);
  const remember = (i: number) => {
    if (i >= 0 && fresh[i]) covered.add(xs[i], ys[i]);
  };
  for (let i = 0; i < at.length; i++) {
    remember(i - LAG);
    fresh[i] = covered.near(xs[i], ys[i]) ? 0 : 1;
  }
  for (let i = at.length - LAG; i < at.length; i++) remember(i);
  dropShortRuns(fresh, 0);
  dropShortRuns(fresh, 1);

  const lines: Position[][] = [];
  let steps = 0;
  for (let i = 0; i < fresh.length; i++) {
    if (!fresh[i]) continue;
    let end = i;
    while (end + 1 < fresh.length && fresh[end + 1]) end++;
    steps += end - i + 1;
    const start = at[Math.max(0, i - JOIN)];
    const stop = end + JOIN < at.length ? at[end + JOIN] : line.length - 1;
    const piece = [pointAt(line, start)];
    for (let vertex = Math.floor(start) + 1; vertex < stop; vertex++) piece.push(line[vertex]);
    piece.push(pointAt(line, stop));
    lines.push(piece);
    i = end;
  }
  return { lines, meters: steps * STEP };
}

function pointAt(line: Position[], place: number): Position {
  const i = Math.min(Math.floor(place), line.length - 2);
  const t = place - i;
  return [line[i][0] + (line[i + 1][0] - line[i][0]) * t, line[i][1] + (line[i + 1][1] - line[i][1]) * t];
}

/** The different ground covered by these routes, oldest first. */
export function buildGround(routes: Position[][]): Piece {
  const covered = new Covered();
  const lines: Position[][] = [];
  let meters = 0;
  for (const route of routes) {
    const piece = cover(route, covered);
    lines.push(...piece.lines);
    meters += piece.meters;
  }
  return { lines, meters };
}
