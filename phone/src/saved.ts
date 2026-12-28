import { forgetAreaNames } from "./areas";
import type { Filters } from "./data";
import { SPORTS } from "./sports";

/** What this phone keeps between visits. The service worker saves the map here as it downloads. */
const CACHE = "atlas-data";
const SIGNED_OUT = "atlas-signed-out";
const FILTERS = "atlas-filters";

export async function savedAtlas(url: string): Promise<Response | null> {
  try {
    return (await (await caches.open(CACHE)).match(url, { ignoreVary: true })) ?? null;
  } catch {
    return null;
  }
}

export async function forgetAtlas() {
  forgetAreaNames();
  saveFilters(ALL);
  try {
    await caches.delete(CACHE);
  } catch {
    // Storage is blocked, so nothing was saved.
  }
}

const ALL: Filters = { sports: new Set(SPORTS.map((sport) => sport.key)), year: null };

/** The filter from last time. The sports turned off are what is kept, so a sport added later starts out shown. */
export function savedFilters(years: number[]): Filters {
  try {
    const { off, year } = JSON.parse(localStorage.getItem(FILTERS) ?? "{}") as { off?: string[]; year?: number | null };
    return {
      sports: new Set(SPORTS.map((sport) => sport.key).filter((key) => !off?.includes(key))),
      year: year && years.includes(year) ? year : null,
    };
  } catch {
    return ALL;
  }
}

export function saveFilters({ sports, year }: Filters) {
  const off = SPORTS.map((sport) => sport.key).filter((key) => !sports.has(key));
  try {
    if (off.length || year !== null) localStorage.setItem(FILTERS, JSON.stringify({ off, year }));
    else localStorage.removeItem(FILTERS);
  } catch {
    // Storage is blocked. The filter still works until the atlas is closed.
  }
}

/** Signing out without a signal can't reach the server, so remember that it still has to be told. */
export const signOutPending = {
  get(): boolean {
    try {
      return localStorage.getItem(SIGNED_OUT) !== null;
    } catch {
      return false;
    }
  },
  set(pending: boolean) {
    try {
      if (pending) localStorage.setItem(SIGNED_OUT, "1");
      else localStorage.removeItem(SIGNED_OUT);
    } catch {
      // Storage is blocked. Signing out still works while there is a signal.
    }
  },
};
