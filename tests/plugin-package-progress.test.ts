/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { boot } from "../core/index.ts";
import { PackageProgress } from "../core/package-progress.ts";
import { OfficialPlugins } from "../core/official-plugins.ts";
import { officialUpdateEntries } from "../core/official-update-registry.ts";
import { marketplaceFixture } from "./marketplace-fixture.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const progress = "/api/plugin-packages/progress";
const community = "/api/community-plugins";
const official = "/api/official-plugins";

test("progress excludes cached files and expired samples, and restarts only a retried file", t => {
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  const progress = new PackageProgress();
  const operation = {id:"demo", name:"demo", action:"install"} as const;
  progress.begin(operation);
  const dependency = progress.transfer(40), cached = progress.transfer(100), main = progress.transfer(200);
  dependency({stage:"verifying", receivedBytes:40, totalBytes:40});
  cached({stage:"cached", receivedBytes:0, totalBytes:0});
  const chunk = (receivedBytes: number) => main({stage:"downloading", receivedBytes, totalBytes:200});
  chunk(0);
  clock = 500;
  chunk(100);
  assert.deepEqual(progress.snapshot().active, {...operation, phase:"downloading", receivedBytes:140,
    totalBytes:240, bytesPerSecond:200});
  clock += 2100;
  assert.equal(progress.snapshot().active?.bytesPerSecond, 0);
  chunk(150);
  chunk(0);
  assert.equal(progress.snapshot().active?.receivedBytes, 40);
  assert.equal(progress.snapshot().active?.bytesPerSecond, 0);
  clock += 500;
  chunk(200);
  progress.stage("verifying");
  assert.deepEqual(progress.snapshot().active, {...operation, phase:"verifying", receivedBytes:240,
    totalBytes:240, bytesPerSecond:0});
  progress.clear();
  assert.deepEqual(progress.snapshot(), {active:null});
});

function barrier() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { open, wait };
}

// Zero prefetch means the next pull acknowledges that the previous chunk reached disk.
function slowRelease(bytes: Buffer) {
  const first = barrier(), second = barrier(), more = barrier(), finish = barrier();
  const size = Math.floor(bytes.length / 3);
  let index = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (index === 1) { first.open(); await more.wait; }
      if (index === 2) { second.open(); await finish.wait; }
      controller.enqueue(bytes.subarray(index * size, index === 2 ? bytes.length : (index + 1) * size));
      if (++index === 3) controller.close();
    },
  }, { highWaterMark: 0 });
  return { first, second, more, finish, size, body };
}

for (const source of ["official", "community"] as const) {
  test(source + " download lets a fresh console read progress and all lists before the next chunk", async t => {
    const root = await temporaryDirectory("whale-package-progress-");
    const f = marketplaceFixture(t);
    const notes = f.plugin("notes");
    f.publish([notes]);
    await mkdir(join(root, "config"));
    await writeFile(join(root, "config/config.json"), JSON.stringify({
      web: { port: 0, open_browser_on_start: false }, network: { download_mode: "github" },
      channels: { web: { persona: "one" } }, personas: { one: { file: "one.md", name: "合成甲" } },
      providers: [], models: [], memory: { root: "memory" }, log: { level: "error" },
    }));
    let host: Awaited<ReturnType<typeof boot>> | undefined;
    t.after(async () => { await host?.close(); });
    const app = host = await boot(root);
    const port = (app.web.server.address() as { port: number }).port;
    assert.notEqual(port, 9270);
    const origin = "http://127.0.0.1:" + port;
    async function login() {
      const login = await fetch(origin + "/api/login", { method: "POST", body: "{}" });
      assert.equal(login.status, 200);
      const cookie = login.headers.get("set-cookie")!.split(";")[0];
      await login.json();
      return async (path: string, input?: unknown, expected = 200) => {
        const response = await fetch(origin + path, {
          method: input ? "POST" : "GET", headers: { cookie, origin, "content-type": "application/json" },
          body: JSON.stringify(input), signal: AbortSignal.timeout(input ? 20_000 : 5_000),
        });
        const data = await response.json();
        assert.equal(response.status, expected, path + " " + (data.error ?? ""));
        return data;
      };
    }
    const tab = await login();
    const updating = source === "official";
    const id = updating ? "gallery" : notes.id;
    let url = notes.verifiedReleases![0].assetUrl;
    if (updating) {
      // Serve a synthetic reviewed upgrade for a known official identity. No shipped files change.
      const registry = JSON.parse(f.assets.get(f.registryURL)!.toString());
      const entry = registry.plugins.find((p: any) => p.id === id);
      const release = async (version: string) => {
        const pack = f.plugin(id, version).verifiedReleases![0], bytes = f.assets.get(pack.assetUrl)!;
        const decoded = gunzipSync(bytes);
        const inventory = decoded.subarray(0, decoded.indexOf(10) + 1);
        const inventorySha256 = createHash("sha256").update(inventory).digest("hex");
        if (version === "1.0.0") {
          const cache = join(root, ".artifacts/official-packages");
          await mkdir(cache, { recursive: true });
          await writeFile(join(cache, inventorySha256 + ".inventory.json"), inventory);
        }
        const assetUrl = entry.repository + "/releases/download/v" + version + "/plugin.wlpkg.gz";
        f.assets.set(assetUrl, bytes);
        return { ...pack, assetUrl, inventorySha256, delivery: "github-release", platform: process.platform, arch: process.arch };
      };
      entry.verifiedReleases = [await release("1.0.0")];
      const manager = OfficialPlugins.forUpdate(app.runtime, officialUpdateEntries(registry), []);
      await manager.apply((await manager.list()).plugins.find(p => p.id === id)!);
      const next = await release("1.1.0");
      entry.verifiedReleases.unshift(next);
      f.assets.set(f.registryURL, Buffer.from(JSON.stringify(registry)));
      url = next.assetUrl;
      const check = await tab("/api/plugin-updates/check", {});
      assert.ok(check.updates.some((p: any) => p.id === id && p.latestVersion === next.version));
    }
    const target = { id, version: "1.1.0", source };
    const plan = updating ? await tab("/api/plugin-updates/preview", target)
      : (await tab(community)).plugins.find((p: any) => p.id === id);
    assert.ok(plan.planKey, plan.reason);
    const request = { ...(updating ? target : { id, action: "install" }), planKey: plan.planKey };
    const path = (updating ? "/api/plugin-updates" : community) + "/apply";
    const bytes = f.assets.get(url)!;
    if (!updating) {
      const corrupt = Buffer.from(bytes);
      corrupt[0] ^= 1;
      f.assets.set(url, corrupt);
      assert.match((await tab(path, request, 400)).error, /SHA-256/);
      assert.equal(app.runtime.records.has(id), false);
      f.assets.set(url, bytes);
    }
    const anonymous = await fetch(origin + progress);
    assert.equal(anonymous.status, 401);
    await anonymous.json();
    assert.deepEqual(await tab(progress), { active: null });

    const stream = slowRelease(bytes);
    const mockFetch = globalThis.fetch;
    let downloads = 0;
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) !== url) return mockFetch(input, init);
      downloads++;
      return new Response(stream.body);
    });
    const pending = tab(path, request);
    const waitForChunk = async (ready: Promise<void>) => {
      assert.equal(await Promise.race([ready, pending]), undefined, "operation completed before the download");
    };
    let duplicate: Promise<unknown> | undefined;
    try {
      await waitForChunk(stream.first.wait);
      const other = await login();
      duplicate = other(path, request, 409);
      // Observe early failures immediately, then propagate them when both requests settle.
      void duplicate.catch(() => {});
      const start = performance.now();
      const [local, managed, catalog, approved] = await Promise.all([
        other("/api/status"), other(community + "/manage"), other(official), other(community),
      ]);
      t.diagnostic("Management and both lists read with transfer paused in " + Math.round(performance.now() - start) + " ms");
      assert.equal(local.plugins.find((p: any) => p.id === id)?.version, updating ? "1.0.0" : undefined);
      assert.deepEqual(managed.plugins, []);
      const gallery = catalog.plugins.find((p: any) => p.id === "gallery");
      assert.equal(gallery.installedVersion, updating ? "1.0.0" : null);
      assert.equal(approved.plugins.find((p: any) => p.id === notes.id).installed, false);
      const check = async (client: typeof tab, receivedBytes: number) => {
        const { active } = await client(progress);
        assert.ok(Number.isFinite(active.bytesPerSecond) && active.bytesPerSecond >= 0);
        if (receivedBytes === stream.size * 2) assert.ok(active.bytesPerSecond > 0, "fresh chunk must have a transfer rate");
        assert.deepEqual(active, { id, name: plan.name, action: plan.action, phase: "downloading",
          totalBytes: bytes.length, receivedBytes, bytesPerSecond: active.bytesPerSecond });
      };
      await check(other, stream.size);
      stream.more.open();
      await waitForChunk(stream.second.wait);
      await Promise.all([check(tab, stream.size * 2), check(other, stream.size * 2)]);
    } finally {
      stream.more.open();
      stream.finish.open();
      await Promise.all([pending, duplicate]);
    }
    assert.equal(downloads, 1);
    assert.deepEqual(await tab(progress), { active: null });
    assert.equal(app.runtime.records.get(id)?.manifest.version, updating ? "1.1.0" : "1.0.0");
    const refreshed = await tab(updating ? official : community + "/manage");
    const installed = refreshed.plugins.find((p: any) => p.id === id);
    assert.equal(updating ? installed.installedVersion : installed.version, updating ? "1.1.0" : "1.0.0");
  });
}
