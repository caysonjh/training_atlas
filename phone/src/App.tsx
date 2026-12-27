import { useCallback, useEffect, useRef, useState } from "react";
import { AtlasView } from "./AtlasView";
import { readAtlas, type Atlas, type AtlasFile } from "./data";
import { forgetAtlas, savedAtlas, signOutPending } from "./saved";
import { SignIn } from "./SignIn";

type State = { kind: "loading" } | { kind: "signed-out" } | { kind: "empty" } | { kind: "error" } | { kind: "ready"; atlas: Atlas };

const DATA_URL = import.meta.env.VITE_DEMO === "1" ? "./demo/atlas.json" : "./api/atlas";

async function tellServerSignedOut() {
  try {
    const response = await fetch("./api/session", { method: "DELETE", signal: AbortSignal.timeout(8000) });
    if (response.ok) signOutPending.set(false);
  } catch {
    // Tried again the next time the app opens.
  }
}

export function App() {
  const [state, setState] = useState<State>({ kind: "loading" });

  // Goes up on every load and sign-out, so a slow answer can't undo what came after it.
  const latest = useRef(0);

  const load = useCallback(async () => {
    const turn = ++latest.current;
    const show = (next: State) => {
      if (turn === latest.current) setState(next);
    };
    if (signOutPending.get()) {
      show({ kind: "signed-out" });
      return void tellServerSignedOut();
    }
    // Open what is on the phone right away, then look for a newer map.
    let shown: string | null = null;
    const saved = await savedAtlas(DATA_URL);
    if (saved) {
      try {
        show({ kind: "ready", atlas: readAtlas((await saved.json()) as AtlasFile) });
        shown = saved.headers.get("ETag") ?? "";
      } catch {
        // A damaged copy is replaced by the download below.
      }
    }
    try {
      const response = await fetch(DATA_URL);
      if (response.status === 401) {
        if (turn === latest.current) await forgetAtlas();
        return show({ kind: "signed-out" });
      }
      if (response.ok) {
        if (shown && shown === response.headers.get("ETag")) return;
        return show({ kind: "ready", atlas: readAtlas((await response.json()) as AtlasFile) });
      }
      if (shown !== null) return;
      if (response.status === 404) return show({ kind: "empty" });
      show({ kind: response.status === 503 ? "signed-out" : "error" });
    } catch {
      if (shown === null) show({ kind: "error" });
    }
  }, []);

  useEffect(() => void load(), [load]);

  async function signOut() {
    latest.current++;
    signOutPending.set(true);
    setState({ kind: "signed-out" });
    // Clear the phone's own copy first, so signing out works without a signal.
    await forgetAtlas();
    await tellServerSignedOut();
  }

  function signedIn() {
    signOutPending.set(false);
    setState({ kind: "loading" });
    void load();
  }

  if (state.kind === "ready") return <AtlasView atlas={state.atlas} onSignOut={signOut} />;
  if (state.kind === "signed-out") return <SignIn onSignedIn={signedIn} />;
  return (
    <main className="notice" aria-live="polite">
      {state.kind === "loading" && <p>Opening your atlas</p>}
      {state.kind === "empty" && (
        <>
          <h1>No tracks here yet</h1>
          <p>Run scripts/publish_phone.sh on your computer to send your atlas to this phone.</p>
        </>
      )}
      {state.kind === "error" && (
        <>
          <h1>Your atlas didn’t load</h1>
          <p>Check your connection. Once it has loaded on this phone, it also opens offline.</p>
        </>
      )}
      {state.kind !== "loading" && <button className="primary" onClick={load}>Try again</button>}
    </main>
  );
}
