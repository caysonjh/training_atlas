/**
 * Lets the daily cloud update read the phone map and send back a newer one.
 * It is a Worker of its own, `training-atlas-phone-upload`, so the phone app
 * itself still has no way to be written to.
 *
 * Nothing permanent opens it. Each run makes a random key and, through the
 * Cloudflare account, saves only that key's SHA-256 under `update:<hash>` in
 * the same storage as the map, set to expire within minutes.
 *
 * Bindings: ATLAS is the phone app's KV namespace. TRAINING is the D1 database
 * that the nightly Garmin sync fills, which this only reads.
 */
type Env = { ATLAS: KVNamespace; TRAINING: D1Database };

const MAP = "atlas.json.gz";
const BACKUP = "atlas.previous.json.gz";

async function isOpen(request: Request, env: Env): Promise<boolean> {
  const key = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get("Authorization") ?? "")?.[1];
  if (!key) return false;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return (await env.ATLAS.get(`update:${hash}`)) !== null;
}

async function readMap(env: Env): Promise<Response> {
  const { value, metadata } = await env.ATLAS.getWithMetadata<{ etag?: string }>(MAP, "arrayBuffer");
  if (!value) return new Response("No map yet", { status: 404 });
  return new Response(value, { headers: { "Content-Type": "application/gzip", "X-Fingerprint": metadata?.etag ?? "" } });
}

async function writeMap(request: Request, env: Env): Promise<Response> {
  const fingerprint = request.headers.get("X-Fingerprint") ?? "";
  const body = await request.arrayBuffer();
  const start = new Uint8Array(body.slice(0, 2));
  if (!/^[0-9a-f]{32}$/.test(fingerprint) || start[0] !== 0x1f || start[1] !== 0x8b) return new Response("Not a map", { status: 400 });

  const current = await env.ATLAS.getWithMetadata<{ etag?: string }>(MAP, "arrayBuffer");
  // Someone published since this run read the map, so its changes would be lost.
  if ((current.metadata?.etag ?? "") !== request.headers.get("X-Replaces")) return new Response("The map has changed", { status: 409 });
  if (current.value) await env.ATLAS.put(BACKUP, current.value, { metadata: current.metadata });
  await env.ATLAS.put(MAP, body, { metadata: { etag: fingerprint } });
  return Response.json({ bytes: body.byteLength });
}

async function readActivities(env: Env): Promise<Response> {
  const { results } = await env.TRAINING.prepare(
    `select activity_id as id, name, type, distance_km, json_extract(raw, '$.startTimeGMT') as started_at,
       json_extract(raw, '$.privacy.typeKey') as privacy
     from activities where json_extract(raw, '$.startLatitude') is not null order by started_at`,
  ).all();
  return Response.json(results);
}

export default {
  async fetch(request, env): Promise<Response> {
    if (!(await isOpen(request, env))) return new Response("Not found", { status: 404 });
    const route = `${request.method} ${new URL(request.url).pathname}`;
    if (route === "GET /map") return readMap(env);
    if (route === "PUT /map") return writeMap(request, env);
    if (route === "GET /activities") return readActivities(env);
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
