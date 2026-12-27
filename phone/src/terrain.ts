import maplibregl from "maplibre-gl";

/**
 * The free terrain tiles have some wildly wrong heights in them: a 5,194 m spike
 * at Quail Creek dam in Utah, for one, and pits up to 14 km deep along the coast.
 * In 3D they stand out as needles and holes, and routes get dragged along. This
 * finds them as each tile loads and fills them in from the ground around them.
 *
 * Tiles are read and written here rather than through a canvas, because browsers
 * that guard against fingerprinting change canvas pixels slightly, and a small
 * change in color is a big change in height.
 */
const SCHEME = "ground";
const SIZE = 256;
const REACH = 3;

type Raster = { width: number; height: number; rgb: Uint8Array<ArrayBuffer> };

/** The tile address to give the map so its tiles come through here first. */
export function repaired(tiles: string): string {
  maplibregl.addProtocol(SCHEME, async ({ url }, { signal }) => {
    const address = url.slice(`${SCHEME}://`.length);
    const response = await fetch(address, { signal });
    if (!response.ok) throw new Error(`Terrain tile failed to load (${response.status})`);
    const original = await response.arrayBuffer();
    const [z, , y] = address.match(/(\d+)\/(\d+)\/(\d+)\.png$/)!.slice(1).map(Number);
    return {
      // An unrepaired tile is better than a missing one.
      data: await repairTile(original, z, y).catch(() => original),
      cacheControl: response.headers.get("Cache-Control"),
      expires: response.headers.get("Expires"),
    };
  });
  return `${SCHEME}://${tiles}`;
}

export async function repairTile(png: ArrayBuffer, z: number, y: number): Promise<ArrayBuffer> {
  const raster = await readPng(png);
  const { rgb, width, height } = raster;
  const heights = new Float32Array(width * height);
  for (let i = 0; i < heights.length; i++) {
    heights[i] = rgb[i * 3] * 256 + rgb[i * 3 + 1] + rgb[i * 3 + 2] / 256 - 32768;
  }
  const fixes = findBadHeights(heights, width, metersPerPixel(z, y));
  if (!fixes.size) return png;
  for (const [i, meters] of fixes) {
    const value = Math.round((meters + 32768) * 256);
    rgb.set([value >> 16, (value >> 8) & 255, value & 255], i * 3);
  }
  return writePng(raster);
}

function metersPerPixel(z: number, y: number) {
  const latitude = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z)));
  return (40_075_016 * Math.cos(latitude)) / (SIZE * 2 ** z);
}

/**
 * Heights that stand far above or below the middle height of the ground around
 * them, with the height to use instead. The allowance grows with the size of a
 * pixel, so steep mountains seen from far out are left alone.
 */
export function findBadHeights(heights: Float32Array, width: number, pixelMeters: number): Map<number, number> {
  const allowance = Math.max(300, 2.5 * pixelMeters);
  const rows = heights.length / width;
  const suspect = new Uint8Array(heights.length);
  // Only ground near a sudden step needs the slower check, and most tiles have none.
  const mark = (row: number, column: number) => {
    for (let r = Math.max(0, row - REACH); r <= Math.min(rows - 1, row + REACH); r++) {
      suspect.fill(1, r * width + Math.max(0, column - REACH), r * width + Math.min(width, column + REACH + 1));
    }
  };
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < width; column++) {
      const i = row * width + column;
      const across = column + 1 < width ? Math.abs(heights[i + 1] - heights[i]) : 0;
      const down = row + 1 < rows ? Math.abs(heights[i + width] - heights[i]) : 0;
      if (Math.max(across, down) > allowance / 2) mark(row, column);
    }
  }
  const fixes = new Map<number, number>();
  const around: number[] = [];
  suspect.forEach((marked, i) => {
    if (!marked) return;
    const row = Math.floor(i / width);
    const column = i % width;
    around.length = 0;
    for (let r = Math.max(0, row - REACH); r <= Math.min(rows - 1, row + REACH); r++) {
      for (let c = Math.max(0, column - REACH); c <= Math.min(width - 1, column + REACH); c++) around.push(heights[r * width + c]);
    }
    around.sort((a, b) => a - b);
    const middle = around[around.length >> 1];
    if (Math.abs(heights[i] - middle) > allowance) fixes.set(i, middle);
  });
  return fixes;
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/** Reads the one kind of PNG the terrain tiles use: 8-bit RGB, not interlaced. */
export async function readPng(file: ArrayBuffer): Promise<Raster> {
  const bytes = new Uint8Array(file);
  const view = new DataView(file);
  if (SIGNATURE.some((byte, i) => bytes[i] !== byte)) throw new Error("Not a PNG");
  let width = 0;
  let height = 0;
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for (let at = 8; at < bytes.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const start = at + 8;
    if (type === "IHDR") {
      width = view.getUint32(start);
      height = view.getUint32(start + 4);
      if (bytes[start + 8] !== 8 || bytes[start + 9] !== 2 || bytes[start + 12] !== 0) throw new Error("Unexpected kind of PNG");
    } else if (type === "IDAT") parts.push(bytes.subarray(start, start + length));
    at = start + length + 4;
  }
  const lines = await pipe(new Blob(parts), new DecompressionStream("deflate"));
  const stride = width * 3;
  if (lines.length !== (stride + 1) * height) throw new Error("Incomplete PNG");

  // Each line is stored as its difference from the pixels to the left and above.
  const rgb = new Uint8Array(stride * height);
  for (let row = 0; row < height; row++) {
    const filter = lines[row * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const at = row * stride + i;
      const left = i >= 3 ? rgb[at - 3] : 0;
      const up = row ? rgb[at - stride] : 0;
      const corner = row && i >= 3 ? rgb[at - stride - 3] : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const toLeft = Math.abs(up - corner);
        const toUp = Math.abs(left - corner);
        const toCorner = Math.abs(left + up - 2 * corner);
        guess = toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner;
      }
      rgb[at] = lines[row * (stride + 1) + 1 + i] + guess;
    }
  }
  return { width, height, rgb };
}

export async function writePng({ width, height, rgb }: Raster): Promise<ArrayBuffer> {
  const stride = width * 3;
  const lines = new Uint8Array((stride + 1) * height);
  for (let row = 0; row < height; row++) lines.set(rgb.subarray(row * stride, (row + 1) * stride), row * (stride + 1) + 1);
  const header = new Uint8Array(13);
  new DataView(header.buffer).setUint32(0, width);
  new DataView(header.buffer).setUint32(4, height);
  header.set([8, 2], 8);
  const data = await pipe(new Blob([lines]), new CompressionStream("deflate"));
  return new Blob([new Uint8Array(SIGNATURE), chunk("IHDR", header), chunk("IDAT", data), chunk("IEND", new Uint8Array())]).arrayBuffer();
}

function chunk(type: string, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(data.length + 12);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set([...type].map((letter) => letter.charCodeAt(0)), 4);
  out.set(data, 8);
  let crc = ~0;
  for (const byte of out.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  view.setUint32(out.length - 4, ~crc >>> 0);
  return out;
}

async function pipe(blob: Blob, through: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(blob.stream().pipeThrough(through)).arrayBuffer());
}
