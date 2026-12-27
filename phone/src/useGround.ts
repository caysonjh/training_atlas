import { useEffect, useMemo, useRef, useState } from "react";
import { matches, type Filters, type Track } from "./data";
import type { Piece } from "./ground";
import type { GroundRequest } from "./ground.worker";
import { SPORTS, type SportKey } from "./sports";

export type Ground = {
  /** Each sport's own ground for the chosen year, ticked or not. Null until it has been worked out. */
  bySport: Record<SportKey, Piece> | null;
  /** Ground covered by the ticked sports together. A road used for two sports counts once. */
  totalMeters: number | null;
};

/** Counts unique ground off the main thread, and keeps each answer so going back to a filter is instant. */
export function useGround(tracks: Track[], filters: Filters): Ground {
  const worker = useRef<Worker | null>(null);
  const asked = useRef(new Set<string>());
  const [answers, setAnswers] = useState<Record<string, Piece>>({});

  useEffect(() => {
    const created = new Worker(new URL("./ground.worker.ts", import.meta.url), { type: "module" });
    created.postMessage({ lines: tracks.map((track) => track.line) });
    created.onmessage = (event: MessageEvent<{ key: string; piece: Piece }>) =>
      setAnswers((current) => ({ ...current, [event.data.key]: event.data.piece }));
    worker.current = created;
    asked.current = new Set();
    setAnswers({});
    return () => {
      created.terminate();
      worker.current = null;
    };
  }, [tracks]);

  const { year, sports } = filters;
  const ticked = SPORTS.filter((sport) => sports.has(sport.key)).map((sport) => sport.key);
  const keyFor = (keys: string[]) => `${year ?? "all"}:${keys.join("+")}`;
  const totalKey = keyFor(ticked);

  useEffect(() => {
    const ask = (keys: string[], draw: boolean) => {
      const key = keyFor(keys);
      if (asked.current.has(key)) return;
      asked.current.add(key);
      const only: Filters = { sports: new Set(keys), year };
      const include = tracks.flatMap((track, index) => (matches(track, only) ? [index] : []));
      worker.current?.postMessage({ key, include, draw } satisfies GroundRequest);
    };
    for (const sport of SPORTS) ask([sport.key], true);
    ask(ticked, ticked.length === 1);
  }, [tracks, totalKey]);

  return useMemo(() => {
    const found = SPORTS.map((sport) => [sport.key, answers[keyFor([sport.key])]] as const);
    return {
      bySport: found.every(([, piece]) => piece) ? (Object.fromEntries(found) as Record<SportKey, Piece>) : null,
      totalMeters: answers[totalKey]?.meters ?? null,
    };
  }, [answers, totalKey]);
}
