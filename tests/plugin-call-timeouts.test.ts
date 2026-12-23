/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Runtime } from "../core/runtime.ts";
import { Tools } from "../core/tools.ts";
import { ModelConfig } from "../core/model-config.ts";
import { Logger } from "../core/logger.ts";
import { startWeb } from "../core/web.ts";
import { pluginRuntimeOptions } from "../core/plugin-process.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const views = await import(new URL("../core/ui/views.js", import.meta.url).href);
const session = { id: "call-timeout-test", permission: "full" };

test("插件运行配置接受单插件调用时长覆盖，并拒绝越界值", () => {
  const options = pluginRuntimeOptions({ callTimeoutMs: 800, callTimeouts: { "voice-gsv": 1800000, "agents/codex": 50 } });
  assert.equal(options.callTimeoutMs, 800);
  assert.deepEqual(options.callTimeouts, { "voice-gsv": 1800000, "agents/codex": 50 });
  assert.deepEqual(pluginRuntimeOptions().callTimeouts, {});
  assert.throws(() => pluginRuntimeOptions({ callTimeouts: { "voice-gsv": 49 } }), /callTimeouts/);
  assert.throws(() => pluginRuntimeOptions({ callTimeouts: { "voice-gsv": 3600001 } }), /callTimeouts/);
  assert.throws(() => pluginRuntimeOptions({ callTimeouts: { "voice-gsv": 12.5 } }), /callTimeouts/);
  assert.throws(() => pluginRuntimeOptions({ callTimeouts: { "Bad ID": 1000 } }), /callTimeouts/);
  assert.throws(() => pluginRuntimeOptions({ callTimeouts: [] as any }), /callTimeouts/);
});

test("单个插件的调用时长覆盖：重载后插件进程与宿主等待两端都换新值", { timeout: 20000 }, async (t) => {
  const root = await temporaryDirectory("whale-call-timeouts-");
  const logger: any = { secrets: [], log() {}, debug() {}, info() {}, warn() {}, error() {} };
  const runtime = new Runtime(root, logger, { startupTimeoutMs: 1500, callTimeoutMs: 800, heartbeatTimeoutMs: 800, stopTimeoutMs: 250 });
  const tools = new Tools(logger);
  await runtime.builtin("tools", tools);
  await runtime.bus.start();
  t.after(async () => {
    runtime.beginClose();
    await runtime.bus.stop();
  });
  const dir = join(root, "plugins", "slow-call");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "plugin.yaml"), JSON.stringify({ id: "slow-call", name: "slow-call", description: "fixture", version: "1.0.0" }));
  await writeFile(join(dir, "index.ts"), `import { setTimeout as delay } from "node:timers/promises";
    export function apply(ctx) {
      ctx.tools.register({ name: "call_timeout_env", description: "fixture", schema: { type: "object", properties: {} }, danger: "safe",
        async run() { return process.env.WHALE_PLUGIN_CALL_TIMEOUT_MS; } });
      ctx.tools.register({ name: "call_timeout_sleep", description: "fixture", schema: { type: "object", properties: {} }, danger: "safe",
        async run() { await delay(1200); return "slept"; } });
    }`);
  const other = join(root, "plugins", "constructor");
  await mkdir(other);
  await writeFile(join(other, "plugin.yaml"), JSON.stringify({ id: "constructor", name: "other", description: "fixture", version: "1.0.0" }));
  await writeFile(join(other, "index.ts"), "export function apply() {}");
  await runtime.scan();
  const witness = runtime.records.get("constructor");
  assert.equal(witness.status, "active", witness.error);
  // 没有覆盖时用的是全局 800。
  const before = await tools.call("call_timeout_env", {}, session);
  assert.equal(before.ok, true);
  assert.equal(before.result, "800");
  // 800 毫秒的等待装不下 1.2 秒的调用：默认会被切。
  runtime.setPluginCallTimeouts({ "slow-call": 3000 });
  // 覆盖只影响之后重载起来的进程；重载后进程环境换成 3000，宿主等待也放宽。
  await runtime.action("slow-call", "reload");
  const after = await tools.call("call_timeout_env", {}, session);
  assert.equal(after.ok, true);
  assert.equal(after.result, "3000");
  assert.equal(runtime.activeCallTimeouts()["slow-call"], 3000, "活动插件当前实际使用的时长");
  assert.equal(runtime.activeCallTimeouts()["constructor"], 800, "没设覆盖的跟随全局");
  const slept = await tools.call("call_timeout_sleep", {}, session);
  assert.equal(slept.ok, true);
  assert.equal(slept.result, "slept");
  runtime.setPluginCallTimeouts({});
  assert.equal((await tools.call("call_timeout_env", {}, session)).result, "3000");
  await runtime.action("slow-call", "reload");
  assert.equal((await tools.call("call_timeout_env", {}, session)).result, "800");
  assert.equal(runtime.activeCallTimeouts()["slow-call"], 800);
  assert.equal(runtime.records.get("constructor"), witness);
  assert.equal(witness.status, "active");
  const stop = runtime.action("slow-call", "stop");
  const queued = runtime.action("slow-call", "reload", { onlyIfActive: true });
  await stop;
  const stopped = runtime.records.get("slow-call");
  assert.equal(await queued, undefined);
  assert.equal(runtime.records.get("slow-call"), stopped);
  assert.equal(stopped.status, "stopped");
  assert.equal(runtime.pluginState.enabled("slow-call"), false);
});

test("插件调用时长写进 config.json：全局与单插件覆盖各自合并、默认不落盘", async () => {
  const root = await temporaryDirectory("whale-plugin-runtime-config-");
  await mkdir(join(root, "config"));
  const config: any = {
    providers: [{ id: "first", base_url: "https://unused.example/v1", api_key: "k", model: "unused-chat" }],
    personas: { whale: { name: "鲸鲸", provider: "first", file: "memory/personas/whale.md", permission: "ask" } },
    channels: { web: { persona: "whale", permission: "full" } },
    memory: { root: "memory" },
    plugin_runtime: { startupTimeoutMs: 5000 },
  };
  const file = join(root, "config/config.json");
  await writeFile(file, JSON.stringify(config, null, 2));
  const manager = new ModelConfig(root, config, new Logger(join(root, "logs")));
  const initial = manager.pluginRuntimeSettings();
  assert.equal(initial.callTimeoutMs, 600000);
  assert.deepEqual(initial.callTimeouts, {});

  const saved = await manager.setPluginRuntimeSettings(initial.revision, { callTimeoutMs: 900000 });
  assert.equal(saved.callTimeoutMs, 900000);
  let disk = JSON.parse(await readFile(file, "utf8"));
  assert.equal(disk.plugin_runtime.callTimeoutMs, 900000);
  assert.equal(disk.plugin_runtime.startupTimeoutMs, 5000, "别的插件运行字段要留着");

  const withOne = await manager.setPluginRuntimeSettings(saved.revision, { overrides: { "voice-gsv": 1800000 } });
  assert.deepEqual(withOne.callTimeouts, { "voice-gsv": 1800000 });
  disk = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(disk.plugin_runtime.callTimeouts, { "voice-gsv": 1800000 });

  // 多个单插件覆盖互不覆盖。
  const withTwo = await manager.setPluginRuntimeSettings(withOne.revision, { overrides: { "qq/group": 1000 } });
  assert.deepEqual(withTwo.callTimeouts, { "voice-gsv": 1800000, "qq/group": 1000 });

  // null = 删掉覆盖，跟随全局；全部删完就不留 callTimeouts 键。
  const cleared = await manager.setPluginRuntimeSettings(withTwo.revision, { overrides: { "voice-gsv": null, "qq/group": null } });
  assert.deepEqual(cleared.callTimeouts, {});
  disk = JSON.parse(await readFile(file, "utf8"));
  assert.equal("callTimeouts" in disk.plugin_runtime, false);

  // 过期的 revision 会被拒绝。
  await assert.rejects(manager.setPluginRuntimeSettings(initial.revision, { callTimeoutMs: 1000 }), /已变化/);
  // 越界值不会写进配置。
  await assert.rejects(manager.setPluginRuntimeSettings(cleared.revision, { callTimeoutMs: 10 }), /无效/);
  await assert.rejects(manager.setPluginRuntimeSettings(cleared.revision, { overrides: { "voice-gsv": 9 } }), /无效/);
});

test("控制台读写插件调用时长：全局保存不改运行时，单插件覆盖交给运行时", { timeout: 15000 }, async () => {
  const logger = new Logger(await temporaryDirectory("whale-plugin-runtime-api-"));
  const store = {
    revision: "rev-1",
    callTimeoutMs: 600000,
    callTimeouts: {} as Record<string, number>,
    pluginRuntimeSettings() {
      return { revision: this.revision, callTimeoutMs: this.callTimeoutMs, callTimeouts: { ...this.callTimeouts } };
    },
    async setPluginRuntimeSettings(revision: string, input: any) {
      assert.equal(revision, this.revision);
      if (input.callTimeoutMs !== undefined) this.callTimeoutMs = input.callTimeoutMs;
      for (const [id, value] of Object.entries(input.overrides ?? {})) {
        if (value === null) delete this.callTimeouts[id];
        else this.callTimeouts[id] = value as number;
      }
      this.revision = "rev-" + (Number(this.revision.split("-")[1]) + 1);
      return this.pluginRuntimeSettings();
    },
  };
  const applied: any[] = [];
  const reloads: string[] = [];
  let hold: Promise<void> | undefined;
  let signalEntered!: () => void;
  const entered = new Promise<void>(resolve => { signalEntered = resolve; });
  const runtime = { list: () => [{ id: "voice-gsv", status: "stopped" }, { id: "sample", status: "active" }, { id: "web", builtin: true }],
    setPluginCallTimeouts(map: Record<string, number>) { applied.push(map); },
    async action(id: string, action: string) { reloads.push(id + ":" + action);
      if (hold) { signalEntered(); await hold; }
      return { id, status: "active" }; } };
  const config = {
    web: { host: "127.0.0.1", port: 0, password: "test-password" },
    providers: [],
    channels: { web: { persona: "test", permission: "off" } },
  };
  const app = await startWeb(config, {
    logger,
    memory: { status: async () => ({ files: 0 }) },
    sessions: { chat: async () => ({}), current: async () => "s1" },
    modelConfig: store,
  }, runtime);
  const port = (app.server.address() as { port: number }).port;
  const base = "http://127.0.0.1:" + port;
  try {
    const login = await fetch(base + "/api/login", { method: "POST", body: JSON.stringify({ password: "test-password" }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    const asset = await fetch(base + "/ui/plugin-timeouts.js", { headers: { Cookie: cookie } });
    assert.equal(asset.status, 200);
    assert.match(await asset.text(), /pluginTimeoutsButton/);
    const json = async (path: string, body?: unknown) => {
      const response = await fetch(base + path, body === undefined
        ? { headers: { Cookie: cookie } }
        : { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, value: await response.json() as any };
    };
    const initial = await json("/api/plugin-runtime");
    assert.equal(initial.status, 200);
    assert.equal(initial.value.callTimeoutMs, 600000);
    assert.equal(initial.value.defaultCallTimeoutMs, 600000);
    assert.deepEqual(initial.value.bounds, { min: 50, max: 3600000 });
    assert.deepEqual(initial.value.callTimeouts, {});

    const saved = await json("/api/plugin-runtime", { revision: "rev-1", callTimeoutMs: 900000 });
    assert.equal(saved.status, 200);
    assert.equal(saved.value.callTimeoutMs, 900000);
    assert.equal(saved.value.revision, "rev-2");
    assert.equal(applied.length, 0, "全局值要重启宿主才生效，不交给运行时");

    const bad = await json("/api/plugin-runtime", { revision: "rev-2", callTimeoutMs: 10 });
    assert.equal(bad.status, 400);
    assert.equal((await json("/api/plugin-runtime")).value.callTimeoutMs, 900000, "被拒的请求不改设置");
    assert.equal((await json("/api/plugin-runtime", { revision: "rev-2", callTimeoutMs: "fast" })).status, 400);
    assert.equal((await json("/api/plugin-runtime", { revision: "rev-2" })).status, 400);
    assert.equal((await json("/api/plugin-runtime", { revision: "rev-1", callTimeoutMs: 500000 })).status, 409);

    for (const overrides of [{ absent: 50 }, { web: 50 }, { "voice-gsv": 50, absent: 50 }])
      assert.equal((await json("/api/plugin-runtime", { revision: "rev-2", overrides })).status, 404);
    assert.equal(applied.length, 0);
    assert.equal((await json("/api/plugin-runtime", { revision: "rev-2", overrides: {} })).status, 400);
    for (const callTimeoutMs of [49, 3600001, 50.5, null, "50"])
      assert.equal((await json("/api/plugin-runtime", { revision: "rev-2", callTimeoutMs })).status, 400);
    const one = await json("/api/plugin-runtime", { revision: "rev-2", overrides: { "voice-gsv": 1800000 } });
    assert.equal(one.status, 200);
    assert.deepEqual(one.value.callTimeouts, { "voice-gsv": 1800000 });
    assert.deepEqual(applied.at(-1), { "voice-gsv": 1800000 });

    assert.equal((await json("/api/plugin-runtime", { revision: one.value.revision, overrides: { "voice-gsv": 9 } })).status, 400);
    assert.equal((await json("/api/plugin-runtime", { revision: one.value.revision, overrides: { "Bad ID": 1000 } })).status, 400);
    const cleared = await json("/api/plugin-runtime", { revision: one.value.revision, overrides: { "voice-gsv": null } });
    assert.equal(cleared.status, 200);
    assert.deepEqual(cleared.value.callTimeouts, {});
    assert.deepEqual(applied.at(-1), {});
    // 普通保存不重载。
    assert.deepEqual(reloads, []);
    // 带 reload 的单插件保存：保存在服务端请求里顺手重载（同一次请求内完成），停用的插件不重载。
    const reloaded = await json("/api/plugin-runtime", { revision: cleared.value.revision, overrides: { "sample": 4200, "voice-gsv": 5000 }, reload: true });
    assert.equal(reloaded.status, 200);
    assert.deepEqual(reloaded.value.callTimeouts, { "sample": 4200, "voice-gsv": 5000 });
    assert.deepEqual(reloads, ["sample:reload"]);
    assert.deepEqual(reloaded.value.reloaded, [{ id: "sample", ok: true, status: "active" }]);
    // reload 不是布尔值：拒绝。
    assert.equal((await json("/api/plugin-runtime", { revision: reloaded.value.revision, overrides: { "sample": 1234 }, reload: "yes" })).status, 400);
    assert.equal((await json("/api/plugin-runtime", { revision: reloaded.value.revision, callTimeoutMs: 700000, reload: true })).status, 200);
    assert.equal(reloads.length, 1, "全局保存不触发重载");
    let release!: () => void;
    hold = new Promise<void>(resolve => { release = resolve; });
    const save = (revision: string, sample: number) =>
      json("/api/plugin-runtime", { revision, overrides: { sample }, reload: true });
    const a = save(store.revision, 4300);
    await entered;
    const intermediate = await json("/api/plugin-runtime");
    const b = save(intermediate.value.revision, 6300);
    try {
      await new Promise(resolve => setTimeout(resolve, 80));
      assert.equal(store.callTimeouts.sample, 4300, "第一笔重载完成前不能提交下一笔");
      assert.equal(applied.at(-1).sample, 4300);
    } finally { release(); }
    assert.equal((await a).status, 200);
    assert.equal((await b).status, 200);
    assert.equal(applied.at(-1).sample, 6300);
    assert.deepEqual(reloads.slice(1), ["sample:reload", "sample:reload"]);
    assert.equal((await save(intermediate.value.revision, 7300)).status, 409);
    assert.equal(reloads.length, 3);
  } finally {
    await app.close?.();
  }
});

test("插件管理页头有「调用超时」入口", () => {
  const markup = views.renderPlugins({ state: { status: { plugins: [], pluginPages: [] } } });
  assert.match(markup, /id="plugin-timeouts-open"/);
  assert.match(markup, /调用超时/);
});

test("迟到回执按复读的进程值展示，保留其他草稿，复读失败或缺少重载结果不报成功重载", async t => {
  const ui = await import(new URL("../core/ui/plugin-timeouts.js", import.meta.url).href);
  const open: any = {}, globalField = { value: "600000", defaultValue: "600000", validity: {} };
  const rows = ["sample", "other"].map(id => {
    const input: any = { value: "", defaultValue: "", validity: { valid: true }, dataset: { pluginTimeout: id } };
    const button: any = { dataset: { pluginTimeoutSave: id } };
    const live = { textContent: "" };
    const row = { input, button, live, querySelector: (s: string) => s === "button" ? button : s === "input" ? input : live };
    input.closest = button.closest = () => row;
    return row;
  });
  const panel = {
    querySelector: (s: string) => s === "#plugin-timeout-global" ? globalField : s === "#plugin-timeout-global-save" ? {} : null,
    querySelectorAll: (s: string) => s === ".plugin-timeout-item" ? rows : rows.map(row => row.button),
  };
  const note = { textContent: "", closest: () => panel, classList: { toggle() {} } };
  const app = { content: { querySelector: () => open }, dialog() {},
    state: { status: { plugins: rows.map(row => ({ id: row.input.dataset.pluginTimeout, status: "active" })) } } };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else Reflect.deleteProperty(globalThis, "document");
  });
  Object.defineProperty(globalThis, "document", { configurable: true, value: {
    getElementById: (id: string) => id === "plugin-timeout-status" ? note : null,
  } });
  const initial = { revision: "1", callTimeoutMs: 600000, activeGlobalMs: 600000, defaultCallTimeoutMs: 600000,
    callTimeouts: {}, activeCallTimeouts: { sample: 600000 }, bounds: { min: 50, max: 3600000 } };
  const saved = { ...initial, revision: "2", callTimeouts: { sample: 4300 } };
  const fresh = { ...initial, revision: "3", callTimeouts: { sample: 6300 }, activeCallTimeouts: { sample: 5300 } };
  const responses = [initial, saved, fresh, { ...saved, revision: "4" }];
  const posts: any[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    assert.equal(path, "/api/plugin-runtime");
    if (init.body) posts.push(JSON.parse(String(init.body)));
    if (!responses.length) throw Error("offline");
    return Response.json(responses.shift());
  });
  ui.bindPluginTimeouts(app);
  await open.onclick();
  const [sample, other] = rows;
  other.input.value = "5900";
  sample.input.value = "4300";
  sample.input.valueAsNumber = 4300;
  await sample.button.onclick();
  assert.deepEqual(posts, [{ revision: "1", overrides: { sample: 4300 }, reload: true }]);
  assert.equal(sample.input.value, "6300");
  assert.equal(other.input.value, "5900");
  assert.match(note.textContent, /当前配置 6300.*当前生效 5300.*需重载/);
  assert.doesNotMatch(note.textContent, /已保存并重载/);
  assert.match(sample.live.textContent, /5300/);
  sample.input.valueAsNumber = 6300;
  await sample.button.onclick();
  assert.equal(posts[1].revision, "3");
  assert.match(note.textContent, /已保存.*未能确认/);
  assert.doesNotMatch(sample.input.title, /5300/);
  assert.equal(sample.button.disabled, false);
});

test("同版本并发写只有一笔生效，替换磁盘文件失败不会发布新值或阻塞下次保存", async t => {
  const root = await temporaryDirectory("whale-runtime-io-");
  await mkdir(join(root, "config"));
  const file = join(root, "config/config.json");
  const config: any = {
    providers: [{ id: "first", base_url: "https://unused.invalid/v1", model: "chat" }],
    personas: { whale: { name: "test", provider: "first", file: "p.md", permission: "off" } },
    channels: { web: { persona: "whale", permission: "off" } }, memory: { root: "memory" },
  };
  await writeFile(file, JSON.stringify(config));
  const manager = new ModelConfig(root, config, new Logger(join(root, "logs")));
  const { revision } = manager.pluginRuntimeSettings();
  const [saved, stale] = await Promise.allSettled([
    manager.setPluginRuntimeSettings(revision, { callTimeoutMs: 50 }),
    manager.setPluginRuntimeSettings(revision, { callTimeoutMs: 3600000 }),
  ]);
  assert.equal(saved.status, "fulfilled");
  assert.equal(stale.status, "rejected");
  assert.equal(stale.reason.status, 409);
  const previous = manager.pluginRuntimeSettings();
  assert.equal(previous.callTimeoutMs, 50);
  const rename = fs.rename;
  const failure = t.mock.method(fs, "rename", async (from: string, to: string) => {
    if (to === file) throw Object.assign(Error("test disk full"), { code: "ENOSPC" });
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(manager.setPluginRuntimeSettings(previous.revision, { overrides: { sample: 3600000 } }), { status: 500 });
  } finally {
    failure.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(manager.pluginRuntimeSettings(), previous);
  assert.equal(config.plugin_runtime.callTimeouts, undefined);
  assert.deepEqual(await fs.readdir(join(root, "config")), ["config.json"]);
  const retry = await manager.setPluginRuntimeSettings(previous.revision, { callTimeoutMs: 3600000 });
  assert.equal(retry.callTimeoutMs, 3600000);
  assert.equal(pluginRuntimeOptions(JSON.parse(await readFile(file, "utf8")).plugin_runtime).callTimeoutMs, 3600000);
});

test("可选服务回调随消费者使用覆盖时限", async t => {
  const root = await temporaryDirectory("whale-optional-limit-");
  const runtime = new Runtime(root, new Logger(join(root, "logs")), { callTimeoutMs: 250, callTimeouts: { listener: 3000 } });
  t.after(() => runtime.bus.stop());
  await runtime.bus.start();
  const dir = join(root, "plugins/listener");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "plugin.yaml"), JSON.stringify({
    id: "listener", name: "listener", description: "fixture", version: "1.0.0", optionalDepends: ["missing"],
  }));
  await writeFile(join(dir, "index.ts"), `export function apply(ctx) {
    ctx.optional("missing", async () => {
      await new Promise(resolve => setTimeout(resolve, 550));
      ctx.provide("finished", { ok: true });
    });
  }`);
  const plugin = await runtime.loadPath("listener");
  const end = Date.now() + 4000;
  while (plugin.status === "active" && !runtime.services.has("finished") && Date.now() < end)
    await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(plugin.status, "active", plugin.error);
  assert.ok(runtime.services.has("finished"));
});
