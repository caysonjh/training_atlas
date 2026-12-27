import { expect, test } from "vitest";
import updater from "./updater";

const KEY = "ab".repeat(32);
const OLD = "1".repeat(32);
const NEW = "2".repeat(32);

async function setUp() {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(KEY)));
  const store = new Map<string, { value: unknown; metadata?: unknown }>([
    [`update:${[...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`, { value: "1" }],
    ["atlas.json.gz", { value: new Uint8Array([0x1f, 0x8b, 1]).buffer, metadata: { etag: OLD } }],
  ]);
  const env = {
    ATLAS: {
      get: async (name: string) => store.get(name)?.value ?? null,
      getWithMetadata: async (name: string) => store.get(name) ?? { value: null, metadata: null },
      put: async (name: string, value: unknown, options: { metadata: unknown }) => void store.set(name, { value, ...options }),
    },
  };
  const call = (method: string, path: string, key: string, headers = {}, body?: BodyInit) =>
    (updater.fetch as unknown as (r: Request, e: unknown) => Promise<Response>)(
      new Request(`https://atlas.test${path}`, { method, body, headers: { Authorization: `Bearer ${key}`, ...headers } }), env);
  return { store, call };
}
const map = new Uint8Array([0x1f, 0x8b, 2]);

test("nothing opens without a key that was registered", async () => {
  const { call } = await setUp();
  for (const key of ["", "cd".repeat(32), "x"]) expect((await call("GET", "/map", key)).status).toBe(404);
  expect((await call("PUT", "/map", "cd".repeat(32), { "X-Fingerprint": NEW, "X-Replaces": OLD }, map)).status).toBe(404);
});

test("a new map replaces the one it was built from, which is kept as a backup", async () => {
  const { store, call } = await setUp();
  expect((await call("GET", "/map", KEY)).headers.get("X-Fingerprint")).toBe(OLD);
  expect((await call("PUT", "/map", KEY, { "X-Fingerprint": NEW, "X-Replaces": OLD }, map)).status).toBe(200);
  expect(store.get("atlas.json.gz")!.metadata).toEqual({ etag: NEW });
  expect(store.get("atlas.previous.json.gz")!.metadata).toEqual({ etag: OLD });
});

test("a map published in the meantime is not overwritten, nor is one replaced by rubbish", async () => {
  const { store, call } = await setUp();
  expect((await call("PUT", "/map", KEY, { "X-Fingerprint": NEW, "X-Replaces": NEW }, map)).status).toBe(409);
  expect((await call("PUT", "/map", KEY, { "X-Fingerprint": NEW, "X-Replaces": OLD }, "oops")).status).toBe(400);
  expect(store.get("atlas.json.gz")!.metadata).toEqual({ etag: OLD });
});
