/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { boot } from "../core/index.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const marker = "PROVIDER_PRIVATE_MATERIAL_472";
const callTimeoutMs = 2000;

async function fixture(t: TestContext, toolRound: boolean, probe = callTimeoutMs) {
  const root = await temporaryDirectory("whale-context-provider-rpc-");
  let app: any;
  t.after(async () => { await app?.close(); });
  const dir = join(root, "plugins/probe");
  await mkdir(dir, { recursive: true });
  await mkdir(join(root, "config"));
  await writeFile(join(dir, "plugin.yaml"), 'id: probe\nname: Context probe\nversion: 1.0.0\ndescription: Test only\n');
  await writeFile(join(dir, "index.ts"), `export function apply(ctx) {
    const calls = [];
    let cancelled = 0, blocked = '';
    const enqueue = ctx.sessions.enqueue;
    const sessions = ${toolRound ? "ctx.sessions" : "ctx.get('sessions')"};
    const remove = sessions.registerContextProvider?.(async input => {
      if (Object.keys(input).sort().join() !== 'channel,personaId,sessionId,signal,text') throw Error('unexpected context fields');
      const { sessionId, personaId, channel, text, signal } = input;
      calls.push([sessionId, personaId, channel, text, signal instanceof AbortSignal]);
      if (text === 'hello') {
        await Promise.resolve();
        void enqueue({ sessionId, text: 'ignored nested call', signal });
        try { await enqueue({ sessionId, text: 'nested', signal }); }
        catch (error) { blocked = error.message; }
      }
      if (text === 'stall') {
        signal.addEventListener('abort', () => cancelled++, { once: true });
        return new Promise(() => {});
      }
      if (text === 'error') throw Error('PROVIDER_ERROR_SECRET');
      return text === 'empty' ? null : '${marker}';
    });
    ctx.tools.register({ name: 'probe_echo', danger: 'safe', description: 'Test only', schema: {}, run: () => 'ok' });
    ctx.provide('probe', {
      stats: () => ({ pid: process.pid, calls, cancelled, blocked }),
      remove: () => remove(),
      task: sessionId => ctx.sessions.runTransient({ sessionId, text: 'private task', task: { data: {} } }),
    });
  }`);
  await writeFile(join(root, "p.md"), "测试人格");
  await writeFile(join(root, "config/config.json"), JSON.stringify({
    plugin_runtime: { callTimeoutMs, callTimeouts: { probe } }, log: { level: "warn" },
    web: { host: "127.0.0.1", port: 0, open_browser_on_start: false },
    providers: [{ id: "fake", base_url: "https://unused.invalid/v1", api_key: "synthetic-key" }],
    models: [{ id: "chat", provider: "fake", model: "mock", type: "chat", enabled: true, context_window: 16000 }],
    model_bindings: { chat: "chat" }, personas: { p: { name: "P", file: "p.md", model: "chat", permission: "full" } },
    channels: { web: { persona: "p", permission: "full" } }, memory: { root: "memory", diary_enabled: false },
  }));
  app = await boot(root);
  const requests: string[] = [];
  app.llm.chat = async ({ messages }: any) => {
    requests.push(JSON.stringify(messages));
    if (toolRound && requests.length === 1)
      return { text: "", toolCalls: [{ id: "probe", name: "probe_echo", arguments: "{}" }] };
    return { text: "模拟回复", toolCalls: [] };
  };
  const id = await app.sessions.current();
  return { app, id, requests, api: () => app.runtime.services.get("probe").value,
    web: (text: string) => app.channels.web(id, text, () => {}) };
}

test("isolated provider contributes once per chat, never to history or technical tasks, and follows plugin lifetime", async t => {
  const { app, id, requests, api, web } = await fixture(t, true);
  const pid = (await api().stats()).pid;
  assert.notEqual(pid, process.pid);
  await web("hello");
  assert.match((await api().stats()).blocked, /上下文回调内不能发起会话/);
  assert.deepEqual(requests.map(r => r.split(marker).length - 1), [1, 1]);
  await api().task(id);
  assert.deepEqual((await api().stats()).calls, [[id, "p", "web", "hello", true]]);
  await web("empty");
  assert.equal(requests.length, 4);
  assert.ok(!requests.slice(2).join("").includes(marker));
  assert.ok(!JSON.stringify(await app.memory.readSession(id)).includes(marker));
  await app.runtime.action("probe", "reload");
  await web("again");
  assert.equal(requests.at(-1)!.split(marker).length, 2);
  assert.equal((await api().stats()).calls.length, 1);
  await api().remove();
  await web("removed");
  assert.ok(!requests.at(-1)!.includes(marker));
});

test("ignored cancellation settles the provider RPC before its watchdog and a failed callback never blocks chat", { timeout: 15000 }, async t => {
  const { app, requests, api, web } = await fixture(t, false);
  const pid = (await api().stats()).pid;
  await web("stall");
  // Let an abandoned host-side RPC actually expire if the worker failed to settle it.
  await delay(callTimeoutMs + 150);
  const stats = await api().stats();
  assert.equal(stats.pid, pid);
  assert.equal(stats.cancelled, 1);
  await web("error");
  await web("recovered");
  assert.deepEqual(requests.map(r => r.includes(marker)), [false, false, true]);
  assert.ok(!JSON.stringify([app.logger.lines, requests]).includes("PROVIDER_ERROR_SECRET"));
  await app.runtime.action("probe", "stop");
  await web("stopped");
  assert.ok(!requests.at(-1)!.includes(marker));
});

test("短时限插件的上下文回调会先收到取消，避免 RPC 超时切割", async t => {
  const { api, web } = await fixture(t, false, 350);
  const pid = (await api().stats()).pid;
  await web("stall");
  await delay(500);
  const stats = await api().stats();
  assert.equal(stats.pid, pid);
  assert.equal(stats.cancelled, 1);
});
