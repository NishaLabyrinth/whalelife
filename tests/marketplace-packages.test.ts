/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { Runtime } from "../core/runtime.ts";
import { MarketplacePackages } from "../core/marketplace-packages.ts";
import type { MarketplaceRequest } from "../core/plugin-api.ts";
import { marketplaceFixture } from "./marketplace-fixture.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

async function setup(t: TestContext) {
  const root = await temporaryDirectory("whale-marketplace-packages-");
  const runtime = new Runtime(root, { info() {}, warn() {}, error() {} } as any);
  t.after(() => runtime.bus.stop());
  await runtime.bus.start();
  await runtime.scan();
  const fixture = marketplaceFixture(t), invalidate = t.mock.fn();
  const store = new MarketplacePackages(runtime, runtime.packageSignal, invalidate);
  return { root, runtime, store, invalidate, ...fixture };
}

const install: MarketplaceRequest = { id: "notes", version: "1.0.0", source: "community", action: "install" };
const update: MarketplaceRequest = { ...install, action: "update", version: "1.1.0" };

test("browse, install and update run real reviewed packages in child processes and preserve data", async t => {
  const f = await setup(t);
  f.publish([f.plugin("notes")]);
  const item = (await f.store.list(false)).items.find(item => item.id === "notes");
  assert.deepEqual(item, { ...install, name: "notes", description: "合成插件简介", installedVersion: null });
  const plan = await f.store.plan(install);
  assert.deepEqual(plan.steps, [{ id: "notes", action: "install", version: "1.0.0", name: "notes" }]);
  assert.equal(f.runtime.records.has("notes"), false);
  assert.equal(f.downloads.some(url => url.endsWith(".gz")), false);
  await f.store.apply(install, plan.key);
  assert.equal(f.runtime.records.get("notes")?.status, "active");
  assert.ok(f.runtime.records.get("notes")?.execution?.pid);
  await assert.rejects(f.store.apply(install, plan.key));
  const dir = join(f.root, "plugins/notes/data");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "example"), "keep");
  const next = f.plugin("notes", "1.1.0");
  f.publish([next]);
  await assert.rejects(f.store.plan(update), /检查插件更新/);
  assert.equal((await f.store.list(false)).items.find(p => p.id === "notes")?.action, null);
  const checked = await f.store.list(true);
  assert.deepEqual(checked.items.find(item => item.id === "notes"), {
    ...update, name: "notes", installedVersion: "1.0.0", description: "合成插件简介",
  });
  assert.equal((await f.store.list(false)).items.find(p => p.id === "notes")?.action, "update");
  const preview = await f.store.plan(update);
  await assert.rejects(f.store.apply(update, plan.key));
  f.publish([]);
  await assert.rejects(f.store.apply(update, preview.key));
  f.publish([next]);
  await f.store.apply(update, preview.key);
  assert.equal(f.runtime.records.get("notes")?.manifest.version, "1.1.0");
  assert.equal(await readFile(join(dir, "example"), "utf8"), "keep");
  await assert.rejects(f.store.apply(update, preview.key));
  assert.equal(f.invalidate.mock.callCount(), 2);
  assert.equal(f.downloads.filter(url => url.endsWith(".gz")).length, 2);
});

test("replaced approvals, mismatched requests and unsupported operations cannot start a download", async t => {
  const f = await setup(t);
  const notes = f.plugin("notes");
  f.publish([notes]);
  const { key } = await f.store.plan(install);
  await assert.rejects(f.store.apply({ ...install, action: "uninstall" } as any, key));
  await assert.rejects(f.store.apply({ ...install, source: "official" }, key));
  await assert.rejects(f.store.apply({ ...install, version: "1.2.0" }, key));
  f.publish([]);
  await assert.rejects(f.store.apply(install, key));
  notes.verifiedReleases![0].sha256 = "c".repeat(64);
  f.publish([notes]);
  await assert.rejects(f.store.apply(install, key));
  assert.equal(f.downloads.some(url => url.endsWith(".gz")), false);
  assert.equal(f.runtime.records.has("notes"), false);
  const fresh = await f.store.plan(install);
  await assert.rejects(f.store.apply(install, fresh.key));
  assert.equal(f.runtime.records.has("notes"), false);
});

test("dependency actions are pinned and a revoked grant during download stops the entire transaction", async t => {
  const f = await setup(t);
  f.publish([f.plugin("notes", "1.0.0", { base: "1.0.0" }), f.plugin("base")]);
  const plan = await f.store.plan(install);
  assert.deepEqual(plan.steps.map(p => [p.id, p.action]), [["base", "install"], ["notes", "install"]]);
  await assert.rejects(f.store.apply(install, plan.key, () => {
    if (f.downloads.some(url => url.endsWith(".gz"))) throw Error("授权已撤回");
  }), /授权已撤回/);
  assert.equal(f.runtime.records.size, 0);
  await assert.rejects(readFile(join(f.root, "plugins/base/plugin.yaml")), { code: "ENOENT" });
  await assert.rejects(readFile(join(f.root, "plugins/notes/plugin.yaml")), { code: "ENOENT" });
  const base = { ...install, id: "base" };
  await f.store.apply(base, (await f.store.plan(base)).key);
  await assert.rejects(f.store.apply(install, plan.key));
  assert.equal((await f.store.plan(install)).steps[0].action, "reuse");
  await f.runtime.action("base", "stop");
  assert.equal((await f.store.plan(install)).steps[0].action, "enable");
});

async function approveOfficial(f: Awaited<ReturnType<typeof setup>>, ids: string[], version = "1.0.0") {
  const registry = JSON.parse(f.assets.get(f.registryURL)!.toString());
  const cache = join(f.root, ".artifacts/official-packages");
  await mkdir(cache, { recursive: true });
  for (const id of ids) {
    const record = registry.plugins.find((p: any) => p.id === id);
    const pack = f.plugin(id, version, record.parentId ? { [record.parentId]: "1.0.0" } : {});
    const release = pack.verifiedReleases![0], bytes = f.assets.get(release.assetUrl)!;
    const raw = gunzipSync(bytes), inventory = raw.subarray(0, raw.indexOf(10) + 1);
    const inventorySha256 = createHash("sha256").update(inventory).digest("hex");
    await writeFile(join(cache, inventorySha256 + ".inventory.json"), inventory);
    const assetUrl = record.repository + "/releases/download/v" + version + "/plugin.wlpkg.gz";
    f.assets.set(assetUrl, bytes);
    record.verifiedReleases = [{ ...release, platform: process.platform, arch: process.arch,
      delivery: "github-release", inventorySha256, assetUrl }];
  }
  f.assets.set(f.registryURL, Buffer.from(JSON.stringify(registry)));
}

test("official child plans use runtime IDs, and a community plan can depend on an approved official release", async t => {
  const f = await setup(t);
  await approveOfficial(f, ["games", "whale-bay-shops"]);
  f.publish([f.plugin("games/cards", "1.0.0", { games: "1.0.0" })]);
  const request: MarketplaceRequest = { ...install, source: "official", id: "games/whale-bay-shops" };
  const list = await f.store.list(false);
  assert.equal(list.items.find(p => p.id === request.id)?.action, "install");
  const plan = await f.store.plan(request);
  assert.deepEqual(plan.steps.map(p => p.id), ["games", request.id]);
  await assert.rejects(f.store.plan({ ...request, id: "whale-bay-shops" }));
  const card = { ...install, id: "games/cards" };
  assert.deepEqual((await f.store.plan(card)).steps.map(p => p.id), ["games", card.id]);
  await f.store.apply(request, plan.key);
  assert.equal(f.runtime.records.get(request.id)?.status, "active");
  assert.equal((await f.store.plan(card)).steps[0].action, "reuse");
});

test("official installation and replacement use reviewed targets and reject downgrades", async t => {
  const f = await setup(t);
  const first: MarketplaceRequest = { ...install, id: "gallery", source: "official" };
  const next: MarketplaceRequest = { ...first, action: "update", version: "1.1.0" };
  await approveOfficial(f, [first.id]);
  await f.store.apply(first, (await f.store.plan(first)).key);
  await approveOfficial(f, [first.id], next.version);
  const listing = await f.store.list(true);
  assert.equal(listing.items.find(p => p.id === first.id)?.action, "update");
  const plan = await f.store.plan(next);
  await f.store.apply(next, plan.key);
  assert.equal(f.runtime.records.get(first.id)?.manifest.version, next.version);
  await approveOfficial(f, [first.id]);
  assert.equal((await f.store.list(true)).items.find(p => p.id === first.id)?.action, null);
  await assert.rejects(f.store.plan({ ...first, action: "update" }));
  assert.equal(f.runtime.records.get(first.id)?.manifest.version, next.version);
});

test("offline listings and bundled child programs cannot authorize an install", async t => {
  const f = await setup(t);
  const bundled = f.plugin("notes");
  bundled.verifiedReleases![0].bundledPluginIds = ["notes/secondary"];
  f.publish([bundled]);
  const plan = await f.store.plan(install);
  assert.ok(plan.manualOnly);
  await assert.rejects(f.store.apply(install, plan.key), /手动/);
  f.assets.clear();
  const list = await f.store.list(false);
  assert.equal(list.incomplete, true);
  assert.ok(list.items.length > 0);
  assert.ok(list.items.every(item => item.action === null));
  assert.equal(f.runtime.records.size, 0);
});
