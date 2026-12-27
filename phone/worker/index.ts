/**
 * Serves the phone atlas. The app itself holds no personal data; the tracks sit
 * in private KV storage and are only returned to a signed-in phone.
 *
 * There is deliberately no way to write data over HTTP. Uploads go through
 * Wrangler, signed in to the owner's Cloudflare account.
 */
export interface Env {
  ATLAS: KVNamespace;
  ASSETS: Fetcher;
  PHONE_PASSCODE?: string;
}

type AtlasMetadata = { etag?: string };

const COOKIE = "__Host-atlas";
const SESSION_SECONDS = 60 * 60 * 24 * 365;
const MIN_PASSCODE_LENGTH = 16;
const encoder = new TextEncoder();

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

async function sessionKey(passcode: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(passcode), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

/** Changing the passcode changes the signing key, which signs every phone out. */
export async function createSession(passcode: string, now = Date.now()): Promise<string> {
  const expires = String(Math.floor(now / 1000) + SESSION_SECONDS);
  const signature = await crypto.subtle.sign("HMAC", await sessionKey(passcode), encoder.encode(expires));
  const hex = [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${expires}.${hex}`;
}

export async function isValidSession(token: string | undefined, passcode: string, now = Date.now()): Promise<boolean> {
  const match = /^(\d{1,12})\.([0-9a-f]{64})$/.exec(token ?? "");
  if (!match) return false;
  const signature = Uint8Array.from(match[2].match(/../g)!, (pair) => parseInt(pair, 16));
  const valid = await crypto.subtle.verify("HMAC", await sessionKey(passcode), signature, encoder.encode(match[1]));
  return valid && Number(match[1]) > now / 1000;
}

async function passcodeMatches(given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all(
    [given, expected].map(async (value) => new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)))),
  );
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

function readCookie(request: Request): string | undefined {
  return request.headers
    .get("Cookie")
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);
}

const cookie = (value: string, maxAge: number) =>
  `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;

async function signIn(request: Request, passcode: string): Promise<Response> {
  const body = await request.json<{ passcode?: unknown }>().catch(() => null);
  const given = typeof body?.passcode === "string" ? body.passcode.trim() : "";
  if (!(await passcodeMatches(given, passcode))) return json({ error: "wrong_passcode" }, 401);
  return json({ ok: true }, 200, { "Set-Cookie": cookie(await createSession(passcode), SESSION_SECONDS) });
}

async function readAtlas(request: Request, env: Env): Promise<Response> {
  const { value, metadata } = await env.ATLAS.getWithMetadata<AtlasMetadata>("atlas.json.gz", "stream");
  if (!value) return json({ error: "nothing_uploaded" }, 404);
  const etag = metadata?.etag ? `"${metadata.etag}"` : null;
  const headers = new Headers({ "Cache-Control": "private, no-cache", Vary: "Cookie" });
  if (etag) headers.set("ETag", etag);
  // Proxies may weaken the tag, so compare the part inside the quotes.
  if (etag && request.headers.get("If-None-Match")?.replace(/^W\//, "") === etag) {
    await value.cancel();
    return new Response(null, { status: 304, headers });
  }
  headers.set("Content-Type", "application/json");
  headers.set("Content-Encoding", "gzip");
  return new Response(value, { headers, encodeBody: "manual" });
}

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

    const passcode = env.PHONE_PASSCODE ?? "";
    if (passcode.length < MIN_PASSCODE_LENGTH) return json({ error: "passcode_not_set" }, 503);

    if (pathname === "/api/session" && request.method === "POST") return signIn(request, passcode);
    if (pathname === "/api/session" && request.method === "DELETE") {
      return json({ ok: true }, 200, { "Set-Cookie": cookie("", 0) });
    }
    if (!(await isValidSession(readCookie(request), passcode))) return json({ error: "signed_out" }, 401);
    if (pathname === "/api/atlas" && request.method === "GET") return readAtlas(request, env);
    return json({ error: "not_found" }, 404);
  },
} satisfies ExportedHandler<Env>;
