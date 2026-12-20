/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  Context, MarketplaceAPI, MarketplaceItem, MarketplaceQuery, MarketplaceRequest, MarketplaceResult,
} from "whalelife";
import { Runtime } from "../core/runtime.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const target: MarketplaceRequest = { id: "demo", source: "official", action: "install", version: "1.0.0" };
const item: MarketplaceItem = { ...target, installedVersion: null, name: "合成插件", description: "合成简介" };
const query: MarketplaceQuery = { query: "合成", offset: 0, limit: 2, checkUpdates: true };

async function fixture(t: TestContext) {
  const root = await temporaryDirectory("whale-marketplace-rpc-");
  const runtime = new Runtime(root, { info() {}, warn() {}, error() {} } as any);
  t.after(() => runtime.bus.stop());
  await runtime.bus.start();
  const instances: { id: string; signal: AbortSignal }[] = [];
  const calls: { owner: string; input: MarketplaceRequest }[] = [];
  const host = {
    decide() { assert.fail("the console is not a plugin API"); },
    plugin(id: string, signal: AbortSignal) {
      const requestId = "fixture-" + instances.push({ id, signal });
      const result: MarketplaceResult = { requestId, status: "pending", message: "待确认" };
      return {
        async list(input?: MarketplaceQuery) {
          assert.deepEqual(input, query);
          return { items: [item], total: 1, incomplete: false };
        },
        async request(input: MarketplaceRequest) {
          calls.push({ owner: id, input });
          return result;
        },
        async status(key: string) {
          if (key !== requestId) throw Error("不属于该实例");
          return result;
        },
      };
    },
  };
  async function plugin(id: string, code: string) {
    const dir = join(root, "plugins", id.split("/").join("/sub/"));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "plugin.yaml"), JSON.stringify({
      id: id.split("/").at(-1), name: id, description: "合成测试", version: "1.0.0",
    }));
    await writeFile(join(dir, "index.ts"), `export async function apply(ctx) { ${code} }`);
  }
  async function load(id: string) {
    const record = await runtime.loadPath(id);
    assert.equal(record.status, "active", record.error);
    assert.notEqual(record.execution.pid, process.pid);
    return record;
  }
  return { runtime, host, instances, calls, plugin, load };
}

test("an isolated plugin sees only its own marketplace methods, revocable on stop and reload", async t => {
  const f = await fixture(t);
  f.runtime.setMarketplace(f.host);
  await f.plugin("parent", 'ctx.provide("marketplace", { label: "原有扩展服务" });');
  await f.plugin("parent/child", `
    const api = ctx.marketplace;
    if (ctx.get("marketplace").label !== "原有扩展服务") throw Error("named service was replaced");
    if (api.plugin || api.decide || api.settings || api.apply) throw Error("unexpected management interface");
    for (const action of [() => api.list(${JSON.stringify(query)}), () => api.request(${JSON.stringify(target)})]) {
      try { await action(); } catch (error) { if (error.message.includes("等待插件启用")) continue; throw error; }
      throw Error("should not enter the package queue while loading");
    }
    ctx.provide("probe", {
      read: () => api.list(${JSON.stringify(query)}),
      submit: () => api.request(${JSON.stringify(target)}, "parent"),
      status: id => ctx.marketplace.status(id)
    });
  `);
  await f.load("parent");
  const probe = () => f.runtime.records.get("parent/child").local.get("probe");
  const child = await f.load("parent/child");
  assert.equal(f.instances.length, 1);
  assert.equal(f.instances[0].id, "parent/child");
  assert.equal(f.instances[0].signal, child.controller.signal);
  assert.deepEqual(await probe().read(), { items: [item], total: 1, incomplete: false });
  const receipt = await probe().submit();
  assert.equal(receipt.status, "pending");
  assert.deepEqual(await probe().status(receipt.requestId), receipt);
  assert.deepEqual(f.calls, [{ owner: "parent/child", input: target }]);
  await f.runtime.action("parent/child", "reload");
  assert.equal(f.instances[0].signal.aborted, true);
  assert.equal(f.instances[1].signal.aborted, false);
  await assert.rejects(probe().status(receipt.requestId), /不属于该实例/);
  assert.equal(f.calls.length, 1, "reloading must not replay requests");
  await f.runtime.stop("parent");
  assert.equal(f.instances[1].signal.aborted, true);
});

test("the host capability is optional, independent of the plugin service namespace", async t => {
  const f = await fixture(t);
  await f.plugin("marketplace", `
    if (ctx.marketplace !== undefined) throw Error("capability unavailable");
    ctx.provide("marketplace", { label: "旧服务" });
  `);
  await f.load("marketplace");
  assert.equal(f.runtime.services.get("marketplace").value.label, "旧服务");
});

test("the public typed facade cannot submit as another plugin or survive its original instance", async t => {
  const f = await fixture(t);
  f.runtime.setMarketplace(f.host);
  let saved!: MarketplaceAPI;
  const loaded = await f.runtime.load("caller", { name: "合成调用方" }, (ctx: Context) => {
    assert.equal(ctx.get("marketplace", false), undefined);
    assert.ok(ctx.marketplace);
    saved = ctx.marketplace;
    assert.equal(ctx.marketplace, saved);
    assert.deepEqual(Object.keys(saved).sort(), ["list", "request", "status"]);
  });
  assert.equal(loaded.status, "active", loaded.error);
  const receipt = await saved.request.call({ id: "other" }, target);
  assert.equal(f.calls[0].owner, "caller");
  const stopping = f.runtime.stop("caller");
  await assert.rejects(saved.request(target), /停用/);
  await assert.rejects(saved.status(receipt.requestId), /停用/);
  await assert.rejects(saved.list(query), /停用/);
  await stopping;
  assert.equal(f.calls.length, 1);
});
