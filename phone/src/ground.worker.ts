import type { Position } from "./geo";
import { buildGround } from "./ground";

export type GroundRequest = { key: string; include: number[]; draw: boolean };

// Tracks are sent once; after that a request only names which ones to count.
let lines: Position[][] = [];

self.onmessage = (event: MessageEvent<{ lines: Position[][] } | GroundRequest>) => {
  if ("lines" in event.data) {
    lines = event.data.lines;
    return;
  }
  const { key, include, draw } = event.data;
  const { lines: pieces, meters } = buildGround(include.map((index) => lines[index]));
  self.postMessage({ key, piece: { meters, lines: draw ? pieces : [] } });
};
