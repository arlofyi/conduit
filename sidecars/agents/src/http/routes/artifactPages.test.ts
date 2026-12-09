import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ARTIFACT_PAGE_PREFIX, PAGE_POLICY, artifactPageRoutes, loadPageSecret, pageKey, pagePath, sealed } from "./artifactPages";

const secret = "s".repeat(64);
const PAGE = "<!doctype html><p>hi</p>";
const app = artifactPageRoutes({ secret, find: (id) => (id === "art_1" ? { html: PAGE } : null) });
const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers });

describe("an agent's page, served for the window's frame", () => {
  it("serves the page with the policy as a header", async () => {
    const res = await get(pagePath(secret, "art_1"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("content-security-policy")).toBe(PAGE_POLICY);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    // The meta lock is added too, straight after the doctype: two locks, as in Rooms.
    expect(await res.text()).toBe(sealed(PAGE));
  });

  it("puts the meta lock before anything of the page's own", () => {
    expect(sealed("<p>x</p>").startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(sealed("<!DOCTYPE html><html></html>").startsWith('<!DOCTYPE html><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(sealed(PAGE)).toContain(PAGE_POLICY);
  });

  it("refuses any request with an Origin, before looking at the key", async () => {
    expect((await get(pagePath(secret, "art_1"), { origin: "tauri://localhost" })).status).toBe(403);
    expect((await get(`${ARTIFACT_PAGE_PREFIX}/art_1?key=wrong`, { origin: "https://x.example" })).status).toBe(403);
  });

  it("answers one 404 for a wrong key, a missing key, a short key, a non-hex key and an unknown page", async () => {
    const paths = [
      `${ARTIFACT_PAGE_PREFIX}/art_1?key=${"0".repeat(64)}`,
      `${ARTIFACT_PAGE_PREFIX}/art_1`,
      `${ARTIFACT_PAGE_PREFIX}/art_1?key=ab`,
      `${ARTIFACT_PAGE_PREFIX}/art_1?key=zz!!`,
      pagePath(secret, "art_nope"),
    ];
    const bodies = await Promise.all(
      paths.map(async (path) => {
        const res = await get(path);
        expect(res.status).toBe(404);
        return res.text();
      }),
    );
    expect(new Set(bodies).size).toBe(1);
  });

  it("gives each page its own key, carried in its address", () => {
    expect(pageKey(secret, "a")).toMatch(/^[0-9a-f]{64}$/);
    expect(pageKey(secret, "a")).not.toBe(pageKey(secret, "b"));
    expect(pagePath(secret, "a")).toBe(`/api/artifact-pages/a?key=${pageKey(secret, "a")}`);
  });

  it("lets a page reach no network and send no form", () => {
    expect(PAGE_POLICY).toContain("default-src 'none'");
    expect(PAGE_POLICY).toContain("connect-src 'none'");
    expect(PAGE_POLICY).toContain("form-action 'none'");
  });

  it("keeps its secret in a file of its own, private from the start", () => {
    const dir = mkdtempSync(join(tmpdir(), "artifact-pages-"));
    const first = loadPageSecret(dir);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(loadPageSecret(dir)).toBe(first);
    if (process.platform !== "win32") expect(statSync(join(dir, "artifact-page-key")).mode & 0o777).toBe(0o600);
  });
});

describe("the page route in the whole app", () => {
  // Only what the doors themselves read. Nothing behind them is reached here.
  const whole = async () => {
    const { createApp } = await import("../server");
    return createApp({
      config: { embedded: true, allowedOrigins: ["tauri://localhost"], port: 8559 },
      passThroughSecret: "p".repeat(64),
      pageSecret: secret,
      connectors: {},
      sessions: { terminals: () => ({}) },
      token: "the-token",
      toolsToken: "the-tools-token",
    } as never);
  };

  it("is answered by its own door, before the sidecar's token is asked for", async () => {
    // A wrong key is this route's own 404. Behind the token check it would be a 401.
    const res = await (await whole()).request(`${ARTIFACT_PAGE_PREFIX}/art_1?key=${"0".repeat(64)}`);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("That page was not found.");
  });

  it("leaves the artifact's own route behind the token", async () => {
    expect((await (await whole()).request("/api/artifacts/art_1")).status).toBe(401);
  });
});
