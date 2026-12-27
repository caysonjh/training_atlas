import { useEffect, useRef, useState } from "react";
import { matches, type Filters, type Track } from "./data";
import type { Heat } from "./heat";

/** Counts repeats off the main thread, so filters stay responsive with years of data. */
export function useHeat(tracks: Track[], filters: Filters, enabled: boolean): Heat | null {
  const [heat, setHeat] = useState<Heat | null>(null);
  const worker = useRef<Worker | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    const created = new Worker(new URL("./heat.worker.ts", import.meta.url), { type: "module" });
    created.postMessage({ lines: tracks.map((track) => track.line) });
    created.onmessage = (event: MessageEvent<{ request: number; heat: Heat }>) => {
      if (event.data.request === latest.current) setHeat(event.data.heat);
    };
    worker.current = created;
    return () => {
      created.terminate();
      worker.current = null;
    };
  }, [tracks]);

  useEffect(() => {
    if (!enabled) return;
    const include = tracks.flatMap((track, index) => (matches(track, filters) ? [index] : []));
    worker.current?.postMessage({ request: ++latest.current, include });
  }, [tracks, filters, enabled]);

  return heat;
}
