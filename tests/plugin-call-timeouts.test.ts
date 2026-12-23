/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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
  const root = await mkdtemp(join(tmpdir(), "whale-call-timeouts-"));
  const logger: any = { secrets: [], log() {}, debug() {}, info() {}, warn() {}, error() {} };
  const runtime = new Runtime(root, logger, { startupTimeoutMs: 1500, callTimeoutMs: 800, heartbeatTimeoutMs: 800, stopTimeoutMs: 250 });
  const tools = new Tools(logger);
  await runtime.builtin("tools", tools);
  await runtime.bus.start();
  t.after(async () => {
    runtime.beginClose();
    await runtime.bus.stop();
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    await rm(root, { recursive: true, force: true });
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
  await runtime.scan();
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
  const slept = await tools.call("call_timeout_sleep", {}, session);
  assert.equal(slept.ok, true);
  assert.equal(slept.result, "slept");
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

test("控制台读写插件调用时长：全局保存不改运行时，单插件覆盖交给运行时", async () => {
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
  const runtime = { list: () => [], setPluginCallTimeouts(map: Record<string, number>) { applied.push(map); } };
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
  } finally {
    await app.close?.();
  }
});

test("插件管理页头有「调用超时」入口", () => {
  const markup = views.renderPlugins({ state: { status: { plugins: [], pluginPages: [] } } });
  assert.match(markup, /id="plugin-timeouts-open"/);
  assert.match(markup, /调用超时/);
});
