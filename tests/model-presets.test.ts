/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Context, ModelPreset, ModelPresetsAPI } from "whalelife";
import { normalizeModelPreset } from "../core/model-config.ts";
import { Runtime } from "../core/runtime.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const preset = {
  id: "openai", label: "示例网关", types: ["chat", "embedding"],
  protocol: "openai-compatible", baseUrl: "https://gateway.example/v1",
} as const satisfies ModelPreset;

async function host(t: TestContext) {
  const root = await temporaryDirectory("whale-model-presets-");
  const runtime = new Runtime(root, { info() {}, error() {}, warn() {} } as any);
  t.after(() => runtime.bus.stop());
  await runtime.bus.start();
  return runtime;
}

test("preset fields are public, bounded and compatible with the existing model configuration", () => {
  for (const bad of [
    null, [], {}, { ...preset, api_key: "fixture" }, { ...preset, owner: "other" },
    { ...preset, listModels() {} }, { ...preset, id: "../other" }, { ...preset, types: [] },
    { ...preset, types: ["chat", "chat"] }, { ...preset, types: ["invalid"] },
    { ...preset, types: new Array(1) }, { ...preset, protocol: "INVALID" },
    { ...preset, protocol: "dashscope" }, { ...preset, baseUrl: "https://api.deepseek.com" },
    { ...preset, label: " " }, { ...preset, label: "A\u202eB" }, { ...preset, mark: "12345" },
    { ...preset, note: "a".repeat(241) }, { ...preset, label: "a".repeat(81) },
    ...["https://user:pass@example.org", "https://example.org?key=fixture",
      "https://example.org/#key", "file:///test", "/v1", "https://test\n.example",
      "http:example.org", "https://example.org/" + "a".repeat(2048),
      "https://example.org/" + "网".repeat(240)].map(baseUrl => ({ ...preset, baseUrl })),
  ]) assert.throws(() => normalizeModelPreset(bad));
  assert.deepEqual(normalizeModelPreset({ ...preset, baseUrl: preset.baseUrl + "/", label: " 示例网关 " }), preset);
  for (const [protocol, types] of [["dashscope", ["embedding"]], ["example-v1", ["image", "tts"]]]) {
    const input = { ...preset, protocol, types };
    assert.deepEqual(normalizeModelPreset(input), input);
  }
});

test("registration snapshots, duplicate IDs and stale disposers are isolated per plugin instance", async t => {
  const runtime = await host(t);
  const load = async (id: string) => {
    let api!: ModelPresetsAPI;
    const entry = await runtime.load(id, { name: id }, (ctx: Context) => { api = ctx.modelPresets!; });
    assert.equal(entry.status, "active");
    return api;
  };
  const a = await load("one"), b = await load("two");
  const input = { ...preset, types: [...preset.types] };
  const remove = a.register(input);
  input.types.pop();
  assert.throws(() => a.register(preset), /已注册/);
  b.register(preset);
  const entries = runtime.listModelPresets();
  assert.deepEqual(entries, ["one", "two"].map(owner => ({ ...preset, owner })));
  Array.prototype.pop.call(entries[0].types);
  assert.deepEqual(runtime.listModelPresets()[0].types, preset.types);
  await remove();
  const old = a.register(preset);
  await remove();
  assert.equal(runtime.listModelPresets().length, 2);
  const stopping = runtime.stop("one");
  assert.deepEqual(runtime.listModelPresets().map(x => x.owner), ["two"]);
  assert.throws(() => a.register(preset), /停用/);
  await stopping;
  (await load("one")).register(preset);
  await old();
  assert.equal(runtime.listModelPresets().length, 2);
  runtime.beginClose();
  assert.deepEqual(runtime.listModelPresets(), []);
});

test("loading and failed instances never publish presets and registration limits are local", async t => {
  const runtime = await host(t);
  const failed = await runtime.load("bad", { name: "bad" }, (ctx: Context) => {
    ctx.modelPresets!.register(preset);
    assert.deepEqual(runtime.listModelPresets(), []);
    throw Error("fixture failed");
  });
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /fixture failed/);
  assert.deepEqual(runtime.listModelPresets(), []);
  const full = await runtime.load("full", { name: "full" }, async (ctx: Context) => {
    const api = ctx.modelPresets!;
    const dispose = api.register(preset);
    for (let i = 1; i < 32; i++) api.register({ ...preset, id: String(i) });
    assert.throws(() => api.register({ ...preset, id: "next" }), /32/);
    await dispose();
    api.register({ ...preset, id: "next" });
  });
  assert.equal(full.status, "active");
  await runtime.load("other", { name: "other" }, (ctx: Context) => { ctx.modelPresets!.register(preset); });
  assert.equal(runtime.listModelPresets().length, 33);
});
