import type { Position } from "./geo";
import { buildHeat } from "./heat";

// Tracks are sent once; after that a filter change only sends which ones to count.
let lines: Position[][] = [];

self.onmessage = (event: MessageEvent<{ lines: Position[][] } | { request: number; include: number[] }>) => {
  if ("lines" in event.data) {
    lines = event.data.lines;
    return;
  }
  const { request, include } = event.data;
  self.postMessage({ request, heat: buildHeat(include.map((index) => lines[index])) });
};
