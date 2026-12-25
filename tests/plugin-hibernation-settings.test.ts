/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Logger } from "../core/logger.ts";
import { ModelConfig } from "../core/model-config.ts";
import type { HibernationSettings } from "../core/plugin-hibernation.ts";
import { startWeb } from "../core/web.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const defaults = { enabled: false, idleMinutes: 5, alwaysOn: [], idleMinutesByPlugin: {} };
const custom: HibernationSettings = { enabled: true, idleMinutes: 1, alwaysOn: ["test/child"],
  idleMinutesByPlugin: { test: { mode: "plugin" }, "test/child": { mode: "custom", idleMinutes: 30 } } };
const timeouts = { startupTimeoutMs: 5000, callTimeoutMs: 20000, callTimeouts: { test: 1500 } };
// 磁盘上 hibernation 只放旧版认识的三个键，单插件闲置时间与它平级（version 回退时旧版才能启动）。
const stored = (s: HibernationSettings) => ({
  hibernation: { enabled: s.enabled, idleMinutes: s.idleMinutes, alwaysOn: [...s.alwaysOn] },
  ...(Object.keys(s.idleMinutesByPlugin).length ? { idleMinutesByPlugin: s.idleMinutesByPlugin } : {}),
});

async function fixture(plugin_runtime?: object) {
  const root = await temporaryDirectory("whale-hibernation-settings-");
  await mkdir(join(root, "config"));
  const file = join(root, "config/config.json");
  const config = {
    web: { host: "127.0.0.1", port: 0, password: "test-only" },
    channels: { web: { persona: "test", permission: "off" } },
    personas: { test: { name: "测试", file: "memory/personas/test.md" } },
    providers: [],
    plugin_runtime,
  };
  const raw = JSON.stringify(config);
  await writeFile(file, raw);
  const logger = new Logger(join(root, "logs"));
  const modelConfig = new ModelConfig(root, config, logger);
  const disk = async () => JSON.parse(await readFile(file, "utf8"));
  return { root, file, raw, config, logger, modelConfig, disk };
}

test("旧配置读取默认关闭且不落盘，休眠和超时设置共用版本检查并保留彼此的值", async () => {
  for (const runtime of [undefined, timeouts]) {
    const { modelConfig, root, config, raw, file, logger, disk } = await fixture(runtime);
    const { revision, ...initial } = modelConfig.pluginHibernationSettings();
    assert.deepEqual(initial, defaults);
    assert.equal(await readFile(file, "utf8"), raw);
    const saved = await modelConfig.setPluginHibernationSettings(revision, custom);
    assert.deepEqual(config.plugin_runtime, { ...runtime, ...stored(custom) });
    assert.deepEqual(await disk(), { ...JSON.parse(raw), plugin_runtime: config.plugin_runtime });
    await assert.rejects(modelConfig.setPluginRuntimeSettings(revision, { callTimeoutMs: 1234 }), { status: 409 });
    const updated = await modelConfig.setPluginRuntimeSettings(saved.revision, { callTimeoutMs: 1234 });
    await assert.rejects(modelConfig.setPluginHibernationSettings(saved.revision, defaults), { status: 409 });
    const restarted = new ModelConfig(root, await disk(), logger);
    assert.deepEqual(restarted.pluginHibernationSettings(), { revision: updated.revision, ...custom });
    assert.equal(restarted.pluginRuntimeSettings().callTimeoutMs, 1234);
    await writeFile(file, JSON.stringify({ ...await disk(), changed: true }));
    await assert.rejects(restarted.setPluginHibernationSettings(updated.revision, defaults), { status: 409 });
    assert.equal((await disk()).changed, true);
  }
});

async function apiFixture(t: TestContext, settings?: HibernationSettings) {
  const { root, logger, modelConfig, config, disk } = await fixture({ ...timeouts, hibernation: settings });
  const applied: HibernationSettings[] = [];
  const actions: string[] = [];
  const plugins = [
    { id: "test", state: "running", eligible: true, rssBytes: 123456 },
    { id: "test/child", state: "inactive", eligible: false, reason: "已停用", rssBytes: null },
  ];
  const runtime = {
    list: () => [...plugins, { id: "web", builtin: true }],
    hibernationSnapshot: () => plugins,
    async setHibernation(value: HibernationSettings) { applied.push(value); },
    async action(id: string) { actions.push(id); },
  };
  const app = await startWeb(config, { logger, memory: { root: join(root, "memory") }, sessions: {}, modelConfig }, runtime);
  t.after(() => app.close());
  const base = "http://127.0.0.1:" + (app.server.address() as { port: number }).port;
  const url = base + "/api/plugin-hibernation";
  assert.equal((await fetch(url)).status, 401);
  const login = await fetch(base + "/api/login", { method: "POST", body: JSON.stringify({ password: config.web.password }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const request = async (body?: unknown, type = "application/json") => {
    const response = await fetch(url, { headers: { cookie, "Content-Type": type },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });
    return { status: response.status, value: await response.json() as any };
  };
  return { request, applied, actions, plugins, disk, runtime, base, modelConfig };
}

test("控制台读最新内存和休眠状态，保存只热应用一次，保留或移除旧常驻项", async (t) => {
  const original = { ...defaults, alwaysOn: ["uninstalled"] };
  const { request, applied, actions, plugins, disk, base } = await apiFixture(t, original);
  const asset = await fetch(base + "/ui/plugin-hibernation.js");
  assert.equal(asset.status, 200);
  assert.match(await asset.text(), /\/api\/plugin-hibernation/);
  const { value, status } = await request();
  assert.equal(status, 200);
  assert.deepEqual(value, { revision: value.revision, ...original, plugins });
  plugins[0].rssBytes = 654321;
  assert.deepEqual((await request()).value.plugins, plugins);
  assert.equal(applied.length, 0);
  const retained = { ...custom, alwaysOn: [...custom.alwaysOn, "uninstalled"] };
  const saved = await request({ revision: value.revision, ...retained });
  assert.equal(saved.status, 200);
  assert.notEqual(saved.value.revision, value.revision);
  assert.deepEqual(saved.value, { revision: saved.value.revision, ...retained, plugins });
  assert.deepEqual((await disk()).plugin_runtime, { ...timeouts, ...stored(retained) });
  assert.equal((await request({ revision: value.revision, ...defaults })).status, 409);
  const removed = { ...defaults, idleMinutes: 1440 };
  const disabled = await request({ revision: saved.value.revision, ...removed });
  assert.equal(disabled.status, 200);
  assert.equal((await request({ revision: disabled.value.revision, ...original })).status, 404);
  assert.deepEqual(applied, [retained, removed]);
  assert.deepEqual(actions, []);
  assert.deepEqual((await disk()).plugin_runtime, { ...timeouts, ...stored(removed) });
});

test("无效、越界、内置及未安装的常驻选择不保存也不应用，同版本竞争只成功一次", async (t) => {
  const { request, applied, disk } = await apiFixture(t);
  const { revision } = (await request()).value;
  const valid = { revision, ...custom };
  assert.equal((await request(valid, "text/plain")).status, 415);
  for (const body of [null, {}, { revision, enabled: true }, { ...valid, enabled: "true" }, { ...valid, reload: true },
    ...[0, 1441, 1.5, "15"].map(idleMinutes => ({ ...valid, idleMinutes })),
    ...[null, {}, ["../test"], [123], ["test", "test"]].map(alwaysOn => ({ ...valid, alwaysOn })),
    ...["x", [], 1, { test: null }, { test: {} }, { test: { mode: "nope" } }, { test: { mode: "plugin", idleMinutes: 30 } },
      { test: { mode: "custom" } }, { test: { mode: "custom", idleMinutes: 0 } },
      { test: { mode: "custom", idleMinutes: 1441 } }, { test: { mode: "custom", idleMinutes: 1.5 } },
      { test: { mode: "custom", idleMinutes: 30, extra: 1 } }, { "../test": { mode: "plugin" } }]
      .map(idleMinutesByPlugin => ({ ...valid, idleMinutesByPlugin }))])
    assert.equal((await request(body)).status, 400, JSON.stringify(body));
  for (const id of ["web", "missing"]) {
    assert.equal((await request({ ...valid, alwaysOn: [id] })).status, 404);
    assert.equal((await request({ ...valid, idleMinutesByPlugin: { [id]: { mode: "plugin" } } })).status, 404);
  }
  assert.deepEqual((await disk()).plugin_runtime, timeouts);
  assert.equal(applied.length, 0);
  const results = await Promise.all([request(valid), request({ ...valid, idleMinutes: 10 })]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.deepEqual(applied, [custom]);
});

test("保存失败不热应用，热应用返回前不确认成功，后续窗口可按新版本继续保存", { timeout: 10000 }, async (t) => {
  const { request, applied, plugins, disk, runtime, modelConfig } = await apiFixture(t);
  const { revision } = (await request()).value;
  t.mock.method(modelConfig, "setPluginHibernationSettings", async () => {
    throw Object.assign(Error("模拟保存失败"), { status: 500 });
  }, { times: 1 });
  assert.equal((await request({ revision, ...custom })).status, 500);
  assert.equal(applied.length, 0);
  assert.deepEqual((await disk()).plugin_runtime, timeouts);
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const pending = new Promise<void>(resolve => { release = resolve; });
  runtime.setHibernation = async value => {
    if (value.enabled) {
      enter();
      await pending;
      plugins[0].state = "sleeping";
      plugins[0].rssBytes = null;
    }
    applied.push(value);
  };
  const first = request({ revision, ...custom });
  await entered;
  const current = await request();
  const second = request({ revision: current.value.revision, ...defaults });
  try {
    assert.notEqual(current.value.revision, revision);
    assert.deepEqual((await disk()).plugin_runtime, { ...timeouts, ...stored(custom) });
  } finally { release(); }
  assert.equal((await first).value.plugins[0].state, "sleeping");
  assert.equal((await second).status, 200);
  assert.deepEqual(applied, [custom, defaults]);
  assert.deepEqual((await disk()).plugin_runtime, { ...timeouts, ...stored(defaults) });
});

test("单插件闲置时间三档：保存读回、旧页面不带该项也收、自定义分钟要校验", async (t) => {
  const { request, disk, applied } = await apiFixture(t);
  const { revision, ...initial } = (await request()).value;
  assert.deepEqual(initial.idleMinutesByPlugin, {});
  // 旧页面（不带 idleMinutesByPlugin）仍然保存成功（当时还没有覆盖，读回是空表）
  const legacy = await request({ revision, enabled: true, idleMinutes: 5, alwaysOn: [] });
  assert.equal(legacy.status, 200);
  assert.deepEqual(legacy.value.idleMinutesByPlugin, {});
  const next = await request({ revision: legacy.value.revision, enabled: true, idleMinutes: 5, alwaysOn: [],
    idleMinutesByPlugin: { test: { mode: "custom", idleMinutes: 30 }, "test/child": { mode: "plugin" } } });
  assert.equal(next.status, 200);
  assert.deepEqual(next.value.idleMinutesByPlugin, { test: { mode: "custom", idleMinutes: 30 }, "test/child": { mode: "plugin" } });
  assert.deepEqual((await disk()).plugin_runtime.idleMinutesByPlugin,
    { test: { mode: "custom", idleMinutes: 30 }, "test/child": { mode: "plugin" } });
  assert.deepEqual((await disk()).plugin_runtime.hibernation, { enabled: true, idleMinutes: 5, alwaysOn: [] });
  assert.deepEqual(applied.at(-1)!.idleMinutesByPlugin, next.value.idleMinutesByPlugin);
  // 旧页面在已有覆盖时保存：沿用现存的覆盖，不被清空
  const legacy2 = await request({ revision: next.value.revision, enabled: true, idleMinutes: 5, alwaysOn: [] });
  assert.equal(legacy2.status, 200);
  assert.deepEqual(legacy2.value.idleMinutesByPlugin, { test: { mode: "custom", idleMinutes: 30 }, "test/child": { mode: "plugin" } });
  // 已停用插件的旧档可以保留或删；只提交一项（没写的插件=跟随全局）
  const back = await request({ revision: legacy2.value.revision, enabled: true, idleMinutes: 5, alwaysOn: [], idleMinutesByPlugin: {} });
  assert.equal(back.status, 200);
  assert.deepEqual(back.value.idleMinutesByPlugin, {});
});
