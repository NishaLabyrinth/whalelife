/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { PluginProcess, type PluginRuntimeOptions } from "../core/plugin-process.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const context = () => ({ signal: new AbortController().signal, logger: { info() {}, warn() {} } });

// Drive the actual monitor without depending on scheduler delays or process startup speed.
function monitor(t: TestContext, options: PluginRuntimeOptions) {
  const errors: Error[] = [];
  const relay = Object.assign(new EventEmitter(), {
    connected: true, send() {},
    kill() { queueMicrotask(() => relay.emit("exit", null, "SIGKILL")); },
  });
  let interval = 0;
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"] });
  t.mock.method(performance, "now", () => Date.now());
  t.after(() => { t.mock.timers.reset(); t.mock.restoreAll(); syncBuiltinESMExports(); });
  t.mock.method(childProcess, "fork", (_entry: string, _args: string[], options: childProcess.ForkOptions) => {
    interval = Number(options.env?.WHALE_PLUGIN_HEARTBEAT_MS);
    return relay;
  });
  syncBuiltinESMExports();
  const worker = new PluginProcess("monitor", context(), options, error => errors.push(error));
  t.after(() => worker.close(true));
  return { worker, errors, interval,
    tick: (ms: number) => t.mock.timers.tick(ms),
    send: (type: string) => relay.emit("message", { type }),
  };
}

test("cold start waits for ready, then a pulse during initialization advances the five-second deadline", async t => {
  const { worker, errors, interval, tick, send } = monitor(t, {});
  assert.equal(interval, 500);
  const result = assert.rejects(worker.start("fixture"));
  tick(5500);
  assert.equal(errors.length, 0);
  send("ready");
  await Promise.resolve();
  tick(4000);
  send("pulse");
  tick(1000);
  tick(3999);
  assert.equal(errors.length, 0);
  tick(1);
  await result;
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /执行无响应/);
});

test("a process that never becomes ready still has a bounded startup deadline", async t => {
  const { worker, errors, interval, tick } = monitor(t, { startupTimeoutMs: 1500, heartbeatTimeoutMs: 50 });
  assert.equal(interval, 10);
  const result = assert.rejects(worker.start("fixture"), /初始化超时/);
  tick(1499);
  assert.equal(errors.length, 0);
  tick(1);
  await result;
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /初始化超时/);
});

test("closing before worker readiness cannot arm a late monitor", async t => {
  const { worker, errors, tick, send } = monitor(t, {});
  const closed = worker.close(true);
  send("ready");
  await closed;
  tick(15_000);
  assert.deepEqual(errors, []);
});

test("an isolated plugin stays healthy across short heartbeat deadlines even during async initialization", { timeout: 12000 }, async t => {
  const dir = await temporaryDirectory("whale-plugin-heartbeat-");
  await writeFile(join(dir, "index.ts"), "export async function apply() { await new Promise(r => setTimeout(r, 900)); }");
  const errors: Error[] = [];
  const worker = new PluginProcess("healthy", context(), { heartbeatTimeoutMs: 400 }, error => errors.push(error));
  t.after(() => worker.close());
  await worker.start(dir);
  await delay(600);
  await worker.close();
  assert.deepEqual(errors, []);
});
