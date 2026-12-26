/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { boot } from "../core/index.ts";
import { maxConcurrentWakes, PluginWakeQueue } from "../core/plugin-hibernation.ts";
import type { Runtime } from "../core/runtime.ts";
import type { Tools } from "../core/tools.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const settings = { enabled: true, idleMinutes: 1, alwaysOn: [] as string[], idleMinutesByPlugin: {} };
const full = { permission: "full" };
type Fixture = { id: string; setup: string; manifest?: Record<string, unknown> };

async function until(check: () => boolean, label: string) {
  const deadline = Date.now() + 10000;
  while (!check()) {
    assert.ok(Date.now() < deadline, label);
    await delay(20);
  }
}

function tool(name: string, body = "return process.pid;", danger = "safe") {
  return `ctx.tools.register({
    name: "${name}", description: "读取测试数据", danger: "${danger}",
    schema: { type: "object", properties: { key: { type: "string" } } },
    async run(args) { note("${name}"); ${body} }
  });`;
}

// Every activation and invocation leaves a separate mark, including failed starts.
async function fixture(t: TestContext, plugins: Fixture[], enable = true) {
  const root = await temporaryDirectory("whale-hibernation-");
  let host: Awaited<ReturnType<typeof boot>> | undefined;
  t.after(async () => { await host?.close(); });
  await mkdir(join(root, "config"));
  await writeFile(join(root, "config", "config.json"), JSON.stringify({
    log: { level: "error" }, web: { port: 0, open_browser_on_start: false },
    plugin_runtime: enable ? { hibernation: settings } : {},
    providers: [], models: [], model_bindings: {},
    personas: { a: { name: "A", file: "a.md" } },
    channels: { web: { persona: "a", permission: "full" } }, memory: { root: "memory", budget_tokens: 6000 },
  }));
  const directory = (id: string) => join(root, "plugins", id.split("/").join("/sub/"));
  const data = (id: string, file: string) => join(directory(id), "data", file);
  for (const { id, setup, manifest } of plugins) {
    const dir = directory(id);
    await mkdir(join(dir, "data"), { recursive: true });
    await writeFile(join(dir, "plugin.yaml"), JSON.stringify({
      id: id.split("/").at(-1), name: id, description: "hibernation fixture", version: "1.0.0", hibernation: true, ...manifest,
    }));
    await writeFile(join(dir, "index.ts"), `
      import { appendFileSync, existsSync, writeFileSync } from "node:fs";
      const file = name => new URL("./data/" + name, import.meta.url);
      const note = value => appendFileSync(file("trace"), value + "\\n");
      export async function apply(ctx) {
        note("start");
        ${setup}
      }`);
  }
  host = await boot(root);
  const app = host;
  const runtime = app.runtime as Runtime, tools = app.tools as Tools;
  for (const { id } of plugins) {
    const record = runtime.records.get(id);
    assert.equal(record?.status, "active", record?.error ?? id);
    assert.ok(record.execution?.pid && record.execution.pid !== process.pid);
  }
  const snapshot = (id: string) => {
    const row = runtime.hibernationSnapshot().find(item => item.id === id);
    assert.ok(row, id);
    return row;
  };
  const idle = () => runtime.collectIdle(Date.now() + 61000);
  const trace = async (id: string) => (await readFile(data(id, "trace"), "utf8")).trim().split("\n");
  return { app, runtime, tools, snapshot, idle, trace, data, directory };
}

test("sleep is off by default and opt-in only; pinning or disabling wakes a sleeping plugin", async t => {
  const f = await fixture(t, [
    { id: "opted", setup: tool("opted_ping") },
    { id: "legacy", setup: tool("legacy_ping"), manifest: { hibernation: undefined } },
  ], false);
  const { runtime, snapshot } = f;
  await until(() => (snapshot("opted").rssBytes ?? 0) > 0 && (snapshot("legacy").rssBytes ?? 0) > 0, "等待插件内存采样");
  await runtime.collectIdle(Date.now() + 86400000);
  for (const id of ["legacy", "opted"]) assert.equal(snapshot(id).state, "running");
  await runtime.setHibernation(settings);
  await runtime.collectIdle(Date.now() + 1000);
  assert.equal(snapshot("opted").state, "running");
  await f.idle();
  assert.equal(snapshot("opted").state, "sleeping");
  assert.equal(snapshot("legacy").state, "running");
  assert.equal(snapshot("legacy").eligible, false);
  await runtime.setHibernation({ ...settings, alwaysOn: ["opted"] });
  await f.idle();
  assert.equal(snapshot("opted").state, "running");
  await runtime.setHibernation(settings);
  await f.idle();
  assert.equal(snapshot("opted").state, "sleeping");
  await runtime.setHibernation({ ...settings, enabled: false });
  await f.idle();
  assert.equal(snapshot("opted").state, "running");
  assert.deepEqual(await f.trace("opted"), ["start", "start", "start"]);
  assert.deepEqual(await f.trace("legacy"), ["start"]);
});

test("sleep and concurrent wake preserve model request bytes, permissions and isolated task entries", async t => {
  const { runtime, app, tools, idle, trace, snapshot } = await fixture(t, [
    { id: "sample", setup: tool("z_read", "ctx.signal.throwIfAborted(); return process.pid;") + tool("a_write", "return 1;", "ask"), manifest: { depends: ["tools"] } },
    { id: "resident", setup: tool("middle"), manifest: { hibernation: false } },
  ]);
  const bodies: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    bodies.push(String(init.body));
    return new Response("data: [DONE]\n\n");
  });
  const providers = [
    { model: "synthetic", base_url: "http://127.0.0.1:1/v1" },
    { model: "deepseek-flash", base_url: "https://api.deepseek.com/v1" },
    { model: "gemini-test", base_url: "https://generativelanguage.googleapis.com/v1beta/openai/" },
  ];
  const send = async () => {
    for (const provider of providers) await app.llm.chat({
      provider, tools: tools.list(),
      messages: [{ role: "system", content: "合成人格" }, { role: "user", content: "相同输入".repeat(10000) }],
    }, app.toolOrder);
  };
  const scope = tools.openIsolatedContext("one", ["z_read"]);
  t.after(() => tools.closeIsolatedContext(scope.id));
  const isolated = { id: "one", permission: "ask", contextScope: "isolated", contextScopeId: scope.id };
  const before = runtime.records.get("sample").execution;
  const names = [...tools.entries.keys()];
  await send();
  assert.deepEqual(JSON.parse(bodies[0]).tools.map((x: any) => x.function.name)
    .filter((name: string) => ["z_read", "middle", "a_write"].includes(name)), ["a_write", "middle", "z_read"]);
  await idle();
  assert.equal(snapshot("sample").state, "sleeping");
  assert.equal(snapshot("sample").rssBytes ?? 0, 0);
  assert.equal(runtime.records.get("sample").execution, undefined);
  assert.equal(runtime.list().find(p => p.id === "sample")?.status, "active");
  assert.equal(runtime.pluginState.enabled("sample"), true);
  await send();
  assert.equal((await tools.call("z_read", {}, { permission: "off" })).ok, false);
  assert.equal((await tools.call("a_write", {}, { permission: "ask" })).ok, false);
  assert.equal((await tools.call("a_write", {}, { ...isolated, ...full })).ok, false);
  assert.equal(snapshot("sample").state, "sleeping");
  assert.deepEqual(await trace("sample"), ["start"]);
  const calls = await Promise.all([isolated, full, full].map(session => tools.call("z_read", {}, session)));
  const after = runtime.records.get("sample").execution;
  assert.notEqual(after, before);
  for (const call of calls) assert.deepEqual(call, { ok: true, result: after.pid });
  assert.equal(snapshot("sample").state, "running");
  assert.deepEqual(await trace("sample"), ["start", "start", "z_read", "z_read", "z_read"]);
  assert.equal((await tools.call("a_write", {}, { permission: "ask" })).ok, false);
  assert.deepEqual([...tools.entries.keys()], names);
  await send();
  assert.equal(bodies.length, providers.length * 3);
  for (const [index, body] of bodies.entries()) {
    const provider = index % providers.length;
    assert.equal(JSON.parse(body).model, providers[provider].model);
    assert.ok(body === bodies[provider], "工具顺序和定义变化会破坏请求前缀缓存");
  }
});

test("busy work cannot be collected; stop removes sleeping entries without another activation", async t => {
  const { runtime, tools, idle, trace, data, snapshot } = await fixture(t, [
    { id: "busy", setup: `
      let finish;
      const pending = new Promise(resolve => { finish = resolve; });
      ${tool("busy_wait", 'writeFileSync(file("entered"), ""); await pending; return "finished";')}
      ${tool("busy_finish", "finish(); return true;")}` },
  ]);
  const pending = tools.call("busy_wait", {}, full);
  try {
    await until(() => existsSync(data("busy", "entered")), "等待工具开始");
    await idle();
    assert.equal(snapshot("busy").state, "running");
  } finally {
    await tools.call("busy_finish", {}, full);
  }
  assert.deepEqual(await pending, { ok: true, result: "finished" });
  await idle();
  assert.equal(snapshot("busy").state, "sleeping");
  await runtime.action("busy", "stop");
  assert.equal(runtime.pluginState.enabled("busy"), false);
  assert.equal(snapshot("busy").state, "inactive");
  assert.equal(tools.entries.has("busy_wait"), false);
  assert.equal((await tools.call("busy_wait", {}, full)).ok, false);
  await runtime.setHibernation({ ...settings, enabled: false });
  assert.deepEqual(await trace("busy"), ["start", "busy_wait", "busy_finish"]);
});

test("reading a sleeping page wakes its plugin, browsing the list does not; stop removes its route", async t => {
  const path = "/plugins/view/report";
  const { runtime, app, snapshot, idle, trace } = await fixture(t, [
    { id: "view", manifest: { depends: ["web"] }, setup: `
      ctx.web.page("${path}", (_req, res) => {
        note("view");
        res.end("page " + process.pid);
      }, { title: "报告", navigation: true });` },
  ]);
  const url = "http://127.0.0.1:" + app.web.server.address().port;
  const login = await fetch(url + "/api/login", { method: "POST", body: "{}" });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const visit = () => fetch(url + path, { headers: { Cookie: cookie }, signal: AbortSignal.timeout(10000) });
  const pages = app.web.pages();
  assert.ok(pages.some((row: any) => row.owner === "view" && row.path === path));
  await idle();
  assert.deepEqual(app.web.pages(), pages);
  assert.equal(snapshot("view").state, "sleeping");
  const page = await visit();
  assert.equal(page.status, 200);
  assert.equal(await page.text(), "page " + runtime.records.get("view").execution.pid);
  assert.deepEqual(app.web.pages(), pages);
  await idle();
  assert.equal(snapshot("view").state, "sleeping");
  await runtime.action("view", "stop");
  assert.equal((await visit()).status, 404);
  assert.deepEqual(await trace("view"), ["start", "start", "view"]);
});

test("event consumers, service providers and dependents, and POST routes remain resident even with opt-in", async t => {
  const { runtime, tools, snapshot, idle, trace } = await fixture(t, [
    { id: "listener", setup: `ctx.on("tool/called", event => note(event.name));` + tool("events_ping") },
    { id: "provider", setup: `ctx.provide("voice.tone", { value() { return "ok"; } });` + tool("provider_ping") },
    { id: "consumer", manifest: { depends: ["voice.tone"] },
      setup: `const service = ctx.get("voice.tone");` + tool("consume", "return service.value();") },
    { id: "writer", setup: `ctx.web.api("/plugins/writer/save", (_req, res) => res.end("ok"));` + tool("writer_ping") },
  ]);
  await idle();
  for (const id of ["listener", "provider", "consumer", "writer"]) {
    assert.equal(snapshot(id).eligible, false, id);
    assert.equal(snapshot(id).state, "running", id);
    assert.equal(runtime.records.get(id).status, "active");
  }
  assert.deepEqual(await tools.call("consume", {}, full), { ok: true, result: "ok" });
  await runtime.events.drain();
  assert.deepEqual(await trace("listener"), ["start", "consume"]);
});

for (const failure of ["startup", "changed permission", "after effect"] as const) {
  test("wake failure is isolated and never replays a call: " + failure, async t => {
    const setup = failure === "changed permission"
      ? `if (existsSync(file("fail"))) { ${tool("fragile", "return 1;", "ask")} } else { ${tool("fragile")} }`
      : failure === "startup" ? `if (existsSync(file("fail"))) throw Error("cannot restart");` + tool("fragile")
      : tool("fragile", 'throw Error("effect already happened");');
    const { runtime, tools, snapshot, idle, trace, data } = await fixture(t, [
      { id: "fragile", setup }, { id: "other", manifest: { hibernation: false }, setup: tool("other_ping") },
    ]);
    await idle();
    assert.equal(snapshot("fragile").state, "sleeping");
    await writeFile(data("fragile", "fail"), "");
    assert.equal((await tools.call("fragile", {}, { permission: "ask" })).ok, false);
    await until(() => runtime.records.get("fragile").status === "failed", "唤醒异常后应切割故障插件");
    assert.equal(runtime.pluginState.enabled("fragile"), true);
    assert.equal(tools.entries.has("fragile"), false);
    assert.equal((await tools.call("fragile", {}, full)).ok, false);
    assert.equal((await tools.call("other_ping", {}, full)).ok, true);
    assert.deepEqual(await trace("fragile"), failure === "after effect"
      ? ["start", "start", "fragile"] : ["start", "start"]);
  });
}

for (const action of ["stop", "reload", "disable sleep"] as const) {
  test("a call waiting for wake is never delivered to a new instance after " + action, async t => {
    const { runtime, tools, idle, trace, data, snapshot } = await fixture(t, [
      { id: "gated", setup: `
        if (existsSync(file("gate")) && !existsSync(file("entered"))) {
          writeFileSync(file("entered"), "");
          while (!existsSync(file("release"))) await new Promise(resolve => setTimeout(resolve, 20));
        }
        ${tool("gated_call", 'note(args.key); return args.key;')}` },
    ]);
    await idle();
    assert.equal(snapshot("gated").state, "sleeping");
    await writeFile(data("gated", "gate"), "");
    const cancel = new AbortController();
    const pending = tools.call("gated_call", { key: "old" }, { ...full, signal: cancel.signal });
    await until(() => existsSync(data("gated", "entered")), "等待唤醒进入 apply");
    assert.equal(snapshot("gated").state, "waking");
    if (action === "disable sleep") {
      // Setting changes must share this activation and respect a cancelled caller.
      const switched = runtime.setHibernation({ ...settings, enabled: false });
      cancel.abort();
      await writeFile(data("gated", "release"), "");
      await switched;
    } else {
      await runtime.action("gated", action);
    }
    assert.equal((await pending).ok, false);
    if (action === "stop") {
      assert.equal(snapshot("gated").state, "inactive");
      assert.equal(tools.entries.has("gated_call"), false);
      assert.deepEqual(await trace("gated"), ["start", "start"]);
    } else {
      assert.equal(snapshot("gated").state, "running");
      assert.deepEqual(await tools.call("gated_call", { key: "new" }, full), { ok: true, result: "new" });
      const starts = action === "reload" ? ["start", "start", "start"] : ["start", "start"];
      assert.deepEqual(await trace("gated"), [...starts, "gated_call", "new"]);
    }
  });
}

test("wake slots pass to live waiters in order, even if a grant races with cancellation", async () => {
  const queue = new PluginWakeQueue();
  const signal = new AbortController().signal;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const busy = Array.from({ length: maxConcurrentWakes }, () => queue.run(signal, () => gate));
  const started: number[] = [];
  const owners = Array.from({ length: maxConcurrentWakes + 3 }, () => new AbortController());
  const calls = owners.map((owner, i) => queue.run(owner.signal, async () => { started.push(i); }));
  assert.equal(started.length, 0);
  owners[1].abort();
  release();
  // The first waiter has a slot but has not resumed its continuation yet.
  await Promise.resolve();
  owners[0].abort();
  const settled = await Promise.allSettled(calls);
  await Promise.all(busy);
  assert.deepEqual(settled.slice(0, 2).map(r => r.status), ["rejected", "rejected"]);
  assert.deepEqual(started, owners.slice(2).map((_, i) => i + 2));
  let available = 0;
  const reuse = busy.map(() => queue.run(signal, async () => { ++available; }));
  assert.equal(available, maxConcurrentWakes);
  await Promise.all(reuse);
});

test("queued wakes share slots across settings and tools; stopping and failed starts do not block others", async t => {
  const holders = Array.from({ length: maxConcurrentWakes }, (_, i) => "hold" + i);
  const { runtime, tools, snapshot, idle, trace, data } = await fixture(t, [
    ...holders.map(id => ({ id, setup: `
      if (existsSync(file("gate"))) {
        writeFileSync(file("entered"), "");
        while (!existsSync(file("release"))) await new Promise(resolve => setTimeout(resolve, 20));
        if (existsSync(file("fail"))) throw Error("failed wake");
      }
      ${tool(id + "_read")}` })),
    ...["stopped", "reloaded", "queued", "pinned"].map(id => ({ id, setup: tool(id + "_read") })),
    { id: "resident", manifest: { hibernation: false }, setup: tool("resident_read") },
  ]);
  await idle();
  const call = (id: string, signal?: AbortSignal) => tools.call(id + "_read", {}, { ...full, signal });
  const pid = (id: string) => runtime.records.get(id).execution?.pid;
  const resident = pid("resident");
  await Promise.all(holders.map(id => writeFile(data(id, "gate"), "")));
  await writeFile(data(holders[0], "fail"), "");
  const busy = holders.map(id => call(id));
  try {
    await until(() => holders.every(id => existsSync(data(id, "entered"))), "等待唤醒占满名额");
    const cancel = new AbortController();
    const stopped = call("stopped"), reloaded = call("reloaded");
    const cancelled = call("queued", cancel.signal), shared = call("queued");
    await until(() => ["stopped", "reloaded", "queued"].every(id => snapshot(id).state === "waking"), "等待进入队列");
    const pin = runtime.setHibernation({ ...settings, alwaysOn: ["pinned"] });
    cancel.abort();
    assert.deepEqual(await call("resident"), { ok: true, result: resident });
    for (const id of ["stopped", "reloaded", "queued", "pinned"]) {
      assert.equal(pid(id), undefined, id);
      assert.deepEqual(await trace(id), ["start"]);
    }
    await runtime.action("stopped", "stop");
    await runtime.action("reloaded", "reload");
    assert.equal((await stopped).ok, false);
    assert.equal((await reloaded).ok, false);
    await writeFile(data(holders[0], "release"), "");
    assert.equal((await busy[0]).ok, false);
    assert.equal((await cancelled).ok, false);
    assert.deepEqual(await shared, { ok: true, result: pid("queued") });
    await pin;
    assert.equal(snapshot("pinned").state, "running");
    assert.deepEqual(await trace("queued"), ["start", "start", "queued_read"]);
    assert.deepEqual(await trace("pinned"), ["start", "start"]);
  } finally {
    await Promise.all(holders.map(id => writeFile(data(id, "release"), "")));
  }
  for (const reply of await Promise.all(busy.slice(1))) assert.equal(reply.ok, true);
  assert.deepEqual(await trace("stopped"), ["start"]);
  assert.deepEqual(await trace("reloaded"), ["start", "start"]);
  assert.equal(pid("resident"), resident);
});

test("dynamic tools, effects and live timers prevent idle shutdown", async t => {
  const { tools, snapshot, idle, trace } = await fixture(t, [
    { id: "dynamic", setup: tool("install_tool", tool("late_tool") + "return true;") },
    { id: "effect", setup: 'ctx.effect(() => () => note("disposed"));' + tool("effect_ping") },
    { id: "timer", setup: "setInterval(() => {}, 60000);" + tool("timer_ping") },
  ]);
  assert.equal((await tools.call("install_tool", {}, full)).ok, true);
  await idle();
  for (const id of ["dynamic", "effect", "timer"]) assert.equal(snapshot(id).state, "running", id);
  assert.equal((await tools.call("late_tool", {}, full)).ok, true);
  assert.deepEqual(await trace("dynamic"), ["start", "install_tool", "late_tool"]);
  assert.deepEqual(await trace("effect"), ["start"]);
});

test("parents and their independently installed children stay resident", async t => {
  const { snapshot, idle, tools } = await fixture(t, [
    { id: "parent", setup: tool("parent_ping") },
    { id: "parent/child", setup: tool("child_ping") },
  ]);
  await idle();
  for (const id of ["parent", "parent/child"]) {
    assert.equal(snapshot(id).eligible, false);
    assert.equal(snapshot(id).state, "running");
  }
  assert.equal((await tools.call("child_ping", {}, full)).ok, true);
});

test("a startup config write pins the plugin, and a newly introduced write is refused on wake", async t => {
  const save = 'await ctx.config.save("config.json", { value: "startup" });';
  const { snapshot, runtime, data, idle, tools, trace } = await fixture(t, [
    { id: "initial", setup: save + tool("initial_ping") },
    { id: "later", setup: 'if (existsSync(file("change"))) ' + save + tool("later_ping") },
  ]);
  const read = async (id: string) => JSON.parse(await readFile(data(id, "config.json"), "utf8"));
  await idle();
  assert.equal(snapshot("initial").eligible, false);
  assert.equal(snapshot("initial").state, "running");
  assert.deepEqual(await read("initial"), { value: "startup" });
  assert.equal(snapshot("later").state, "sleeping");
  await writeFile(data("later", "config.json"), JSON.stringify({ value: "keep" }));
  await writeFile(data("later", "change"), "");
  assert.equal((await tools.call("later_ping", {}, full)).ok, false);
  await until(() => runtime.records.get("later").status === "failed", "拒绝唤醒时新增的初始化写入");
  assert.deepEqual(await read("later"), { value: "keep" });
  assert.deepEqual(await trace("later"), ["start", "start"]);
  assert.deepEqual(await trace("initial"), ["start"]);
});

test("new children wake their parent and keep both processes resident", async t => {
  const { idle, directory, runtime, trace, snapshot, tools } = await fixture(t, [
    { id: "parent", setup: tool("parent_ping") },
  ]);
  await idle();
  assert.equal(snapshot("parent").state, "sleeping");
  const child = directory("parent/late");
  await mkdir(child, { recursive: true });
  await writeFile(join(child, "plugin.yaml"), JSON.stringify({
    id: "late", name: "late", description: "child", version: "1.0.0", hibernation: true,
  }));
  await writeFile(join(child, "index.ts"), 'export function apply(ctx) { const note = () => {}; ' + tool("late_ping") + ' }');
  assert.equal((await runtime.loadPath("parent/late")).status, "active");
  await idle();
  for (const id of ["parent", "parent/late"]) {
    assert.equal(snapshot(id).eligible, false);
    assert.equal(snapshot(id).state, "running");
  }
  assert.deepEqual(await trace("parent"), ["start", "start"]);
  assert.ok((await tools.call("late_ping", {}, full)).ok);
});

test("changes to a sleeping manifest fail before import, file listeners stay live", async t => {
  const { idle, directory, runtime, trace, snapshot, tools } = await fixture(t, [
    { id: "edit", setup: tool("edit_ping") },
    { id: "watch", setup: 'const { watch } = await import("node:fs"); watch(file("trace"), () => {});' + tool("watch_ping") },
  ]);
  await idle();
  assert.equal(snapshot("watch").state, "running");
  assert.equal(snapshot("watch").eligible, false);
  assert.equal(snapshot("edit").state, "sleeping");
  const manifest = join(directory("edit"), "plugin.yaml");
  await writeFile(manifest, JSON.stringify({ ...JSON.parse(await readFile(manifest, "utf8")), apiVersion: "2" }));
  assert.equal((await tools.call("edit_ping", {}, full)).ok, false);
  assert.equal(runtime.records.get("edit").status, "failed");
  assert.deepEqual(await trace("edit"), ["start"]);
  assert.ok((await tools.call("watch_ping", {}, full)).ok);
});

test("单插件闲置时间三档：跟随全局 / 出厂默认 / 自定义，出厂值来自 plugin.yaml 的 hibernation.idleMinutes", async t => {
  const f = await fixture(t, [
    { id: "factory", setup: tool("factory_ping"), manifest: { hibernation: { idleMinutes: 30 } } },
    { id: "plain", setup: tool("plain_ping") },
  ]);
  const { runtime, snapshot } = f;
  assert.equal(snapshot("factory").pluginIdleMinutes, 30);
  assert.equal(snapshot("plain").pluginIdleMinutes, null);
  // 没配置时算跟随全局（1 分钟），出厂默认只是选项
  assert.equal(snapshot("factory").idleMode, "global");
  assert.equal(snapshot("factory").idleMinutes, 1);
  // 选「出厂默认」：30 分钟没到，这次 1 分钟的空闲检查不动它，别的插件照睡
  await runtime.setHibernation({ ...settings, idleMinutesByPlugin: { factory: { mode: "plugin" } } });
  assert.equal(snapshot("factory").idleMode, "plugin");
  assert.equal(snapshot("factory").idleMinutes, 30);
  await f.idle();
  assert.equal(snapshot("factory").state, "running");
  assert.equal(snapshot("plain").state, "sleeping");
  // 自定义 5 分钟：同样 1 分钟不动它
  await runtime.setHibernation({ ...settings, idleMinutesByPlugin: { factory: { mode: "custom", idleMinutes: 5 } } });
  assert.equal(snapshot("factory").idleMode, "custom");
  assert.equal(snapshot("factory").idleMinutes, 5);
  await f.idle();
  assert.equal(snapshot("factory").state, "running");
  // 自定义 1 分钟：到点就睡
  await runtime.setHibernation({ ...settings, idleMinutesByPlugin: { factory: { mode: "custom", idleMinutes: 1 } } });
  await f.idle();
  assert.equal(snapshot("factory").state, "sleeping");
  // 跟随全局且全局改成 1 分钟（没覆盖）：能睡
  await runtime.setHibernation({ ...settings, idleMinutesByPlugin: {} });
  await f.idle();
  assert.equal(snapshot("factory").state, "sleeping");
});
