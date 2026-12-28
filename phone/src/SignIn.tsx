import { useState, type FormEvent } from "react";

export function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("./api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode }),
      });
      if (response.ok) return onSignedIn();
      setError(
        response.status === 401
          ? "That passcode doesn’t match. It is the one printed when you published from your computer."
          : response.status === 503
            ? "No passcode has been set up yet. Run scripts/publish_phone.sh on your computer."
            : "Signing in isn’t working right now. Try again in a few minutes.",
      );
    } catch {
      setError("No connection. Signing in needs one; after that your atlas opens offline.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="signin">
      <svg className="signin-ridge" viewBox="0 0 390 300" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
        <path d="M0 150 38 128 66 140 112 84 134 102 168 48 196 82 214 70 262 126 290 108 332 150 360 136 390 152V300H0Z" />
        <path d="M0 214 46 186 90 204 140 158 182 190 226 164 274 206 318 184 390 218V300H0Z" />
        <path d="M0 262 70 240 128 256 196 226 260 254 330 236 390 256V300H0Z" />
      </svg>
      <form onSubmit={submit}>
        <h1>Atlas</h1>
        <p>Everywhere you have trained, kept private to you.</p>
        <input type="text" name="username" value="atlas" autoComplete="username" readOnly hidden />
        <label htmlFor="passcode">Passcode</label>
        <input
          id="passcode"
          type="password"
          autoComplete="current-password"
          autoCapitalize="none"
          value={passcode}
          onChange={(event) => setPasscode(event.target.value)}
          aria-describedby={error ? "passcode-error" : undefined}
        />
        {error && <p className="error" id="passcode-error" role="alert">{error}</p>}
        <button className="primary" disabled={busy || !passcode}>{busy ? "Signing in" : "Sign in"}</button>
      </form>
    </main>
  );
}
