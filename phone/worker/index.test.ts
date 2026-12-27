import { expect, test } from "vitest";
import worker, { createSession, isValidSession, type Env } from "./index";

const PASSCODE = "correct-horse-battery";
const env = (passcode?: string, stored = true) =>
  ({
    PHONE_PASSCODE: passcode,
    ASSETS: { fetch: async () => new Response("app") },
    ATLAS: {
      getWithMetadata: async () =>
        stored ? { value: new Blob(["tracks"]).stream(), metadata: { etag: "v1" } } : { value: null, metadata: null },
    },
  }) as unknown as Env;
const call = (path: string, init: RequestInit = {}, e = env(PASSCODE)) =>
  (worker.fetch as unknown as (r: Request, e: Env) => Promise<Response>)(new Request(`https://atlas.test${path}`, init), e);
const signIn = (passcode: unknown, e?: Env) => call("/api/session", { method: "POST", body: JSON.stringify({ passcode }) }, e);

test("tracks are refused without a session, or with a made-up one", async () => {
  expect((await call("/api/atlas")).status).toBe(401);
  const forged = `__Host-atlas=9999999999.${"0".repeat(64)}`;
  expect((await call("/api/atlas", { headers: { Cookie: forged } })).status).toBe(401);
});

test("signing in returns a cookie that opens the tracks", async () => {
  const response = await signIn(PASSCODE);
  const cookie = response.headers.get("Set-Cookie")!;
  expect(cookie).toMatch(/HttpOnly; Secure; SameSite=Strict/);
  const headers = { Cookie: cookie.split(";")[0] };
  const atlas = await call("/api/atlas", { headers });
  expect(atlas.status).toBe(200);
  expect(atlas.headers.get("Cache-Control")).toContain("private");
  expect((await call("/api/atlas", { headers: { ...headers, "If-None-Match": 'W/"v1"' } })).status).toBe(304);
  expect((await call("/api/atlas", { headers }, env(PASSCODE, false))).status).toBe(404);
});

test("wrong or malformed passcodes are refused", async () => {
  for (const bad of ["", "wrong", null, 5, {}]) expect((await signIn(bad)).status).toBe(401);
  expect((await call("/api/session", { method: "POST", body: "not json" })).status).toBe(401);
});

test("a missing or short passcode locks the atlas instead of opening it", async () => {
  expect((await signIn("", env(undefined))).status).toBe(503);
  expect((await signIn("short", env("short"))).status).toBe(503);
});

test("sessions expire, and end when the passcode changes", async () => {
  const token = await createSession(PASSCODE, 0);
  expect(await isValidSession(token, PASSCODE, 1000)).toBe(true);
  expect(await isValidSession(token, PASSCODE, 366 * 86400 * 1000)).toBe(false);
  expect(await isValidSession(token, "a-different-passcode", 1000)).toBe(false);
});

test("nothing can be uploaded over the web", async () => {
  const cookie = (await signIn(PASSCODE)).headers.get("Set-Cookie")!.split(";")[0];
  for (const method of ["PUT", "POST", "DELETE"]) {
    expect((await call("/api/atlas", { method, headers: { Cookie: cookie } })).status).toBe(404);
  }
});
