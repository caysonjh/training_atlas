import { useCallback, useEffect, useState } from "react";
import { AtlasView } from "./AtlasView";
import { readAtlas, type Atlas, type AtlasFile } from "./data";
import { SignIn } from "./SignIn";

type State = { kind: "loading" } | { kind: "signed-out" } | { kind: "empty" } | { kind: "error" } | { kind: "ready"; atlas: Atlas };

const DATA_URL = import.meta.env.VITE_DEMO === "1" ? "./demo/atlas.json" : "./api/atlas";

export function App() {
  const [state, setState] = useState<State>({ kind: "loading" });

  const load = useCallback(async () => {
    try {
      const response = await fetch(DATA_URL);
      if (response.status === 401) return setState({ kind: "signed-out" });
      if (response.status === 404) return setState({ kind: "empty" });
      if (!response.ok) return setState({ kind: response.status === 503 ? "signed-out" : "error" });
      setState({ kind: "ready", atlas: readAtlas((await response.json()) as AtlasFile) });
    } catch {
      setState({ kind: "error" });
    }
  }, []);

  useEffect(() => void load(), [load]);

  async function signOut() {
    // Clear the phone's own copy first, so signing out works without a signal.
    await caches?.delete("atlas-data").catch(() => {});
    await fetch("./api/session", { method: "DELETE" }).catch(() => {});
    setState({ kind: "signed-out" });
  }

  if (state.kind === "ready") return <AtlasView atlas={state.atlas} onSignOut={signOut} />;
  if (state.kind === "signed-out") return <SignIn onSignedIn={load} />;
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
