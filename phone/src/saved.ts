import { forgetAreaNames } from "./areas";

/** What this phone keeps between visits. The service worker saves the map here as it downloads. */
const CACHE = "atlas-data";
const SIGNED_OUT = "atlas-signed-out";

export async function savedAtlas(url: string): Promise<Response | null> {
  try {
    return (await (await caches.open(CACHE)).match(url, { ignoreVary: true })) ?? null;
  } catch {
    return null;
  }
}

export async function forgetAtlas() {
  forgetAreaNames();
  try {
    await caches.delete(CACHE);
  } catch {
    // Storage is blocked, so nothing was saved.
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
