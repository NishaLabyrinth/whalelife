/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { get } from "node:http";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { boot } from "../core/index.ts";
import type { MarketplaceAPI, MarketplaceRequest } from "../core/plugin-api.ts";
import { marketplaceFixture } from "./marketplace-fixture.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const install: MarketplaceRequest = { action: "install", id: "notes", version: "1.0.0", source: "community" };
const update: MarketplaceRequest = { ...install, action: "update", version: "1.1.0" };
const endpoint = "/api/marketplace";

async function setup(t: TestContext) {
  const root = await temporaryDirectory("whale-marketplace-host-");
  const catalog = marketplaceFixture(t);
  const probe = join(root, "plugins/probe");
  let app: any, origin: string, cookie: string, tab: string;
  t.after(async () => { await app?.close(); });
  await mkdir(join(root, "config"));
  await writeFile(join(root, "config/config.json"), JSON.stringify({
    providers: [], models: [], memory: { root: "memory" }, log: { level: "error" },
    network: { download_mode: "github" },
    web: { port: 0, open_browser_on_start: false }, channels: { web: { persona: "one" } },
    personas: { one: { file: "one.md", name: "合成甲", permission: "full" } },
  }));
  await mkdir(join(probe, "src"), { recursive: true });
  await writeFile(join(probe, "plugin.yaml"), JSON.stringify({
    id: "probe", name: "合成申请方", version: "1.0.0", description: "isolated fixture",
  }));
  await writeFile(join(probe, "index.ts"), 'export { apply } from "./src/main.ts";');
  await writeFile(join(probe, "src/main.ts"), `export function apply(ctx) {
    ctx.provide("probe", {
      list: q => ctx.marketplace.list(q),
      request: p => ctx.marketplace.request(p),
      status: id => ctx.marketplace.status(id)
    });
  }`);
  async function start() {
    app = await boot(root);
    app.llm.chat = () => assert.fail("no model calls");
    assert.equal(app.runtime.records.get("probe").status, "active");
    origin = "http://127.0.0.1:" + app.web.server.address().port;
    const login = await fetch(origin + "/api/login", { method: "POST", body: "{}" });
    cookie = login.headers.get("set-cookie")!.split(";")[0];
    await login.json();
    tab = await new Promise<string>((resolve, reject) => {
      get(origin + "/", { headers: { cookie, accept: "text/html", "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document" } }, res => {
        let html = "";
        res.on("data", chunk => { html += chunk; });
        res.on("end", () => resolve(html.match(/name="wl-market-tab" content="([a-f0-9]+)"/)?.[1] ?? ""));
      }).on("error", reject);
    });
    assert.equal(tab.length, 32);
  }
  await start();
  const api = () => app.runtime.services.get("probe").value as MarketplaceAPI;
  async function post(path: string, input: any, status = 200, referer = origin + "/") {
    const res = await fetch(origin + endpoint + path, { method: "POST",
      headers: { cookie, origin, referer, "content-type": "application/json" },
      body: JSON.stringify({ tab, ...input }) });
    const value: any = await res.json();
    assert.equal(res.status, status, path + " " + (value.error ?? ""));
    return value;
  }
  const view = async (): Promise<any> => (await fetch(origin + endpoint, { headers: { cookie } })).json();
  async function set(install: boolean, update: boolean) {
    return post("/settings", { plugin: "probe", version: "1.0.0", revision: (await view()).revision, install, update });
  }
  const decide = (requestId: string, approve: boolean, status = 200) => post("/decide", { requestId, approve }, status);
  async function finish(requestId: string) {
    for (let i = 0; i < 250; i++) {
      const result = await api().status(requestId);
      if (result.status !== "pending") return result.status;
      await delay(20);
    }
    assert.fail("expected the authorized operation to complete");
  }
  return { root, probe, api, set, post, view, decide, finish, ...catalog,
    get app() { return app; }, async restart() { await app.close(); await start(); } };
}

test("default host approval binds a single decision to one plan, even for a full persona", async t => {
  const f = await setup(t);
  f.publish([f.plugin("notes"), f.plugin("declined")]);
  assert.deepEqual((await f.view()).plugins, [
    { id: "probe", name: "合成申请方", version: "1.0.0", install: false, update: false },
  ]);
  assert.equal(f.downloads.length, 0);
  const first = await f.api().list({ query: "notes" });
  assert.equal(first.items[0].action, "install");
  const count = f.downloads.length;
  await f.api().list({ offset: 0, limit: 1 });
  assert.equal(f.downloads.length, count);
  const pending = await f.api().request(install);
  assert.equal(pending.status, "pending");
  assert.deepEqual(await f.api().request(install), pending);
  assert.equal((await f.view()).requests.length, 1);
  assert.equal(f.app.runtime.records.has("notes"), false);
  assert.equal(f.downloads.some(url => url.endsWith(".gz")), false);
  const decision = { requestId: pending.requestId, approve: true };
  await f.post("/decide", { ...decision, tab: "invalid" }, 403);
  await f.post("/decide", decision, 403, "http://localhost/plugins/example");
  await f.post("/decide", { ...decision, id: "different" }, 400);
  const declined = await f.api().request({ ...install, id: "declined" });
  await f.decide(declined.requestId, false);
  assert.equal((await f.api().status(declined.requestId)).status, "declined");
  assert.equal(f.app.runtime.records.has("declined"), false);
  await f.decide(pending.requestId, true);
  await f.decide(pending.requestId, true, 409);
  assert.equal((await f.api().status(pending.requestId)).status, "applied");
  assert.equal(f.app.runtime.records.get("notes").status, "active");
  const downloads = f.downloads.filter(url => url.endsWith(".gz"));
  assert.equal(downloads.length, 1, JSON.stringify(downloads));
  assert.equal((await f.view()).plugins.find((p: any) => p.id === "probe").install, false);
});

test("independent grants survive restart, and auto-update never authorizes installing another plugin", async t => {
  const f = await setup(t);
  f.publish([f.plugin("notes")]);
  await f.set(true, false);
  await f.restart();
  assert.equal(await f.finish((await f.api().request(install)).requestId), "applied");
  const data = join(f.root, "plugins/notes/data");
  await mkdir(data, { recursive: true });
  await writeFile(join(data, "keep.txt"), "preserved");
  f.publish([f.plugin("notes", "1.1.0"), f.plugin("another")]);
  assert.equal((await f.api().list({ query: "notes", checkUpdates: true })).items[0].action, "update");
  const waiting = await f.api().request(update);
  assert.equal((await f.view()).requests[0].status, "pending");
  await f.set(false, true);
  assert.equal((await f.api().status(waiting.requestId)).status, "pending");
  assert.equal(f.app.runtime.records.get("notes").manifest.version, "1.0.0");
  await f.restart();
  assert.equal((await f.view()).requests.length, 0);
  assert.equal((await f.api().status(waiting.requestId)).status, "expired");
  await f.api().list({ checkUpdates: true });
  assert.equal(await f.finish((await f.api().request(update)).requestId), "applied");
  assert.equal(f.app.runtime.records.get("notes").manifest.version, "1.1.0");
  assert.equal(await readFile(join(data, "keep.txt"), "utf8"), "preserved");
  await f.api().request({ ...install, id: "another" });
  assert.equal((await f.view()).requests[0].status, "pending");
  assert.equal(f.app.runtime.records.has("another"), false);
});

test("unknown fields, arbitrary sources, stale tabs, changed plugin code and revoked releases fail closed", async t => {
  const f = await setup(t);
  f.publish([f.plugin("notes")]);
  for (const input of [{ ...install, action: "uninstall" }, { ...install, source: "manual" },
    { ...install, url: "https://unused.invalid" }, { ...install, approved: true }])
    await assert.rejects(f.api().request(input as any));
  await assert.rejects(f.api().list({ limit: 300 }));
  const revision = (await f.view()).revision;
  await f.set(true, true);
  await f.post("/settings", { revision, install: false, update: false, plugin: "probe", version: "1.0.0" }, 409);
  await writeFile(join(f.probe, "src/main.ts"), (await readFile(join(f.probe, "src/main.ts"), "utf8")) + "\n// replaced");
  await f.restart();
  assert.equal((await f.view()).plugins[0].install, false);
  const pending = await f.api().request(install);
  assert.equal((await f.view()).requests[0].status, "pending");
  f.publish([]);
  await f.decide(pending.requestId, true);
  assert.equal((await f.api().status(pending.requestId)).status, "failed");
  assert.deepEqual(await readdir(join(f.root, "plugins")), ["probe"]);
});

test("updating with a new dependency requires both permissions, and a stopped dependency always needs confirmation", async t => {
  const f = await setup(t);
  f.publish([f.plugin("notes")]);
  await f.set(true, false);
  assert.equal(await f.finish((await f.api().request(install)).requestId), "applied");
  const base = f.plugin("base");
  f.publish([base, f.plugin("notes", "1.1.0", { base: "1.0.0" })]);
  await f.set(false, true);
  await f.api().list({ checkUpdates: true });
  const request = await f.api().request(update);
  const pending = (await f.view()).requests[0];
  assert.equal(pending.status, "pending");
  assert.deepEqual(pending.steps.map((s: any) => s.action), ["install", "update"]);
  assert.equal(f.app.runtime.records.has("base"), false);
  await f.decide(request.requestId, true);
  assert.equal((await f.api().status(request.requestId)).status, "applied");
  await f.app.runtime.action("base", "stop");
  await f.set(true, true);
  f.publish([base, f.plugin("second", "1.0.0", { base: "1.0.0" })]);
  await f.api().request({ ...install, id: "second" });
  const next = (await f.view()).requests[0];
  assert.equal(next.status, "pending");
  assert.equal(next.steps[0].action, "enable");
  assert.equal(f.app.runtime.records.has("second"), false);
});

test("stale approvals and settings cannot be used after requester reload, even for the same version", async t => {
  const f = await setup(t);
  f.publish([f.plugin("notes")]);
  const { revision } = await f.view();
  const ticket = await f.api().request(install);
  await f.app.runtime.action("probe", "reload");
  await f.post("/settings", { plugin: "probe", version: "1.0.0", revision, install: true, update: true }, 409);
  await f.decide(ticket.requestId, true, 409);
  assert.equal((await f.api().status(ticket.requestId)).status, "expired");
  assert.equal(f.downloads.some(url => url.endsWith(".gz")), false);
});

test("revocation during an automatic download prevents installation and no retry is scheduled", async t => {
  const f = await setup(t);
  f.publish([f.plugin("notes")]);
  await f.set(true, false);
  const original = globalThis.fetch;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let downloading = false;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith(".gz")) { downloading = true; await gate; }
    return original(url, init);
  });
  const ticket = await f.api().request(install);
  try {
    for (let i = 0; !downloading && i < 250; i++) await delay(20);
    assert.ok(downloading);
    await f.set(false, false);
  } finally { release(); }
  assert.equal(await f.finish(ticket.requestId), "failed");
  assert.equal(f.app.runtime.records.has("notes"), false);
  assert.equal((await f.api().request(install)).requestId, ticket.requestId);
  assert.equal(f.downloads.filter(url => url.endsWith(".gz")).length, 1);
});
