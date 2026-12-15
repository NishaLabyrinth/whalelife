/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";
import { atomic, Memory } from "../core/memory.ts";
import { Logger } from "../core/logger.ts";
import { diagnosticSnapshot } from "../core/execution-archive.ts";
import { storageFailureDetails } from "../core/storage-errors.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const require = createRequire(import.meta.url);
const fs = require("node:fs/promises"), timers = require("node:timers/promises");
const real = { ...fs };
const backoff = [20, 40, 80, 160, 320, 640, 1000];
const failure = (code: string, message = "synthetic storage failure") => Object.assign(Error(message), { code });

async function fixture() {
  const root = await temporaryDirectory("whale-atomic-write-");
  const file = join(root, "index.json");
  await real.writeFile(file, "old data");
  return { root, file };
}

function mockIO(t: TestContext, methods: Record<string, (...args: any[]) => any>, wait?: (ms: number) => Promise<void>) {
  const waits: number[] = [];
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  for (const [name, fn] of Object.entries(methods)) t.mock.method(fs, name, fn);
  t.mock.method(timers, "setTimeout", async (ms: number) => { waits.push(ms); await wait?.(ms); });
  syncBuiltinESMExports();
  return waits;
}

test("atomic success writes one exclusive private temp, replaces once and performs no cleanup or waiting", async t => {
  const f = await fixture();
  let opens = 0, writes = 0, renames = 0, unlinks = 0;
  const waits = mockIO(t, {
    open: async (path: string, flags: string, mode: number) => {
      opens++;
      assert.equal(flags, "wx"); assert.equal(mode, 0o600);
      const handle = await real.open(path, flags, mode), write = handle.writeFile.bind(handle);
      t.mock.method(handle, "writeFile", async (...args: any[]) => { writes++; return write(...args); });
      return handle;
    },
    rename: async (from: string, to: string) => {
      renames++;
      assert.equal(await real.readFile(from, "utf8"), "new data");
      assert.equal(await real.readFile(to, "utf8"), "old data");
      return real.rename(from, to);
    },
    unlink: async () => { unlinks++; throw Error("success must not unlink the consumed temp"); },
  });
  await atomic(f.file, "new data");
  assert.deepEqual({ opens, writes, renames, unlinks }, { opens: 1, writes: 1, renames: 1, unlinks: 0 });
  assert.deepEqual(waits, []);
  assert.equal(await real.readFile(f.file, "utf8"), "new data");
  assert.deepEqual(await real.readdir(f.root), ["index.json"]);
});

for (const code of ["EPERM", "EACCES", "EBUSY"]) {
  test(`atomic retries only the same completed replacement after transient ${code}`, async t => {
    const f = await fixture(), sources = new Set<string>();
    let attempts = 0, opens = 0;
    const waits = mockIO(t, {
      open: async (...args: any[]) => { opens++; return real.open(...args); },
      rename: async (from: string, to: string) => {
        attempts++; sources.add(from);
        assert.equal(await real.readFile(from, "utf8"), "complete new content");
        assert.equal(await real.readFile(to, "utf8"), "old data");
        if (attempts <= 3) throw failure(code);
        return real.rename(from, to);
      },
    });
    await atomic(f.file, "complete new content");
    assert.equal(attempts, 4); assert.equal(opens, 1); assert.equal(sources.size, 1);
    assert.deepEqual(waits, [20, 40, 80]);
    assert.equal(await real.readFile(f.file, "utf8"), "complete new content");
    assert.deepEqual(await real.readdir(f.root), ["index.json"]);
  });
}

test("exhausted replacement retains the old target, stops at eight attempts and preserves the last error", async t => {
  const f = await fixture(), errors: Error[] = [];
  const waits = mockIO(t, { rename: async () => { const error = failure("EPERM"); errors.push(error); throw error; } });
  await assert.rejects(atomic(f.file, "new data"), error => error === errors[7]);
  assert.equal(errors.length, 8); assert.deepEqual(waits, backoff);
  assert.equal(await real.readFile(f.file, "utf8"), "old data");
  assert.deepEqual(await real.readdir(f.root), ["index.json"]);
  const details = storageFailureDetails(errors[7])!;
  assert.equal(details.operation, "atomic_write"); assert.equal(details.phase, "rename");
  assert.equal(details.attempts, 8); assert.equal(details.retry_wait_ms, 2260);
  assert.equal(details.code, "EPERM"); assert.equal(details.target, "index.json");
  assert.match(details.target_id, /^[a-f0-9]{12}$/);
  assert.ok(Number.isInteger(details.elapsed_ms) && details.elapsed_ms >= 0);
  assert.equal(details.cleanup, undefined);
  assert.equal(storageFailureDetails(errors[0]), undefined);
});

for (const code of ["EIO", "ENOSPC", "ENOENT", "EXDEV"]) {
  test(`atomic does not retry a replacement rejected with ${code}`, async t => {
    const f = await fixture(), error = failure(code);
    let attempts = 0;
    const waits = mockIO(t, { rename: async () => { attempts++; throw error; } });
    await assert.rejects(atomic(f.file, "new data"), actual => actual === error);
    assert.equal(attempts, 1); assert.deepEqual(waits, []);
    assert.equal(storageFailureDetails(error)!.attempts, 1);
    assert.equal(await real.readFile(f.file, "utf8"), "old data");
    assert.deepEqual(await real.readdir(f.root), ["index.json"]);
  });
}

test("failed temp creation does not retry or unlink an existing file it does not own", async t => {
  const f = await fixture(), error = failure("EEXIST");
  let temp = "", opens = 0, unlinks = 0;
  const waits = mockIO(t, {
    open: async (path: string) => { opens++; temp = path; await real.writeFile(path, "foreign file"); throw error; },
    unlink: async () => { unlinks++; },
    rename: async () => { assert.fail("cannot rename after failed creation"); },
  });
  await assert.rejects(atomic(f.file, "new data"), actual => actual === error);
  assert.equal(opens, 1); assert.equal(unlinks, 0); assert.deepEqual(waits, []);
  assert.equal(await real.readFile(temp, "utf8"), "foreign file");
  assert.equal(await real.readFile(f.file, "utf8"), "old data");
  assert.equal(storageFailureDetails(error)!.phase, "write_temp");
  assert.equal(storageFailureDetails(error)!.attempts, 1);
});

test("partial temp writes are cleaned without retrying the write or replacing the old target", async t => {
  const f = await fixture(), error = failure("EBUSY");
  let writes = 0, closes = 0;
  const waits = mockIO(t, {
    open: async (...args: any[]) => {
      const handle = await real.open(...args), write = handle.writeFile.bind(handle), close = handle.close.bind(handle);
      t.mock.method(handle, "writeFile", async () => { writes++; await write("partial"); throw error; });
      t.mock.method(handle, "close", async () => { closes++; return close(); });
      return handle;
    },
    rename: async () => { assert.fail("cannot rename a partial write"); },
  });
  await assert.rejects(atomic(f.file, "complete new content"), actual => actual === error);
  assert.equal(writes, 1); assert.equal(closes, 1); assert.deepEqual(waits, []);
  assert.equal(await real.readFile(f.file, "utf8"), "old data");
  assert.deepEqual(await real.readdir(f.root), ["index.json"]);
  assert.equal(storageFailureDetails(error)!.phase, "write_temp");
  assert.equal(storageFailureDetails(error)!.code, "EBUSY");
});

test("a temp close failure never publishes the new content or retries the write", async t => {
  const f = await fixture(), error = failure("EIO");
  let writes = 0, closes = 0;
  const waits = mockIO(t, {
    open: async (...args: any[]) => {
      const handle = await real.open(...args), write = handle.writeFile.bind(handle), close = handle.close.bind(handle);
      t.mock.method(handle, "writeFile", async (...values: any[]) => { writes++; return write(...values); });
      t.mock.method(handle, "close", async () => { if (++closes === 1) throw error; return close(); });
      return handle;
    },
    rename: async () => { assert.fail("cannot publish a temp whose close failed"); },
  });
  await assert.rejects(atomic(f.file, "new data"), actual => actual === error);
  assert.equal(writes, 1); assert.equal(closes, 2); assert.deepEqual(waits, []);
  assert.equal(await real.readFile(f.file, "utf8"), "old data");
  assert.deepEqual(await real.readdir(f.root), ["index.json"]);
  assert.equal(storageFailureDetails(error)!.phase, "write_temp");
});

test("cleanup failure retains the primary error and records only frozen safe diagnostics", async t => {
  const f = await fixture(), error = failure("EIO", "private source path and account secret");
  let temp = "";
  mockIO(t, {
    rename: async (from: string) => { temp = from; throw error; },
    unlink: async () => { throw failure("EACCES", "private temp path"); },
  });
  const ownKeys = Reflect.ownKeys(error);
  await assert.rejects(atomic(f.file, "private payload"), actual => actual === error);
  assert.deepEqual(Reflect.ownKeys(error), ownKeys);
  assert.equal(error.message, "private source path and account secret"); assert.equal(error.code, "EIO");
  assert.equal(await real.readFile(f.file, "utf8"), "old data");
  assert.equal(await real.readFile(temp, "utf8"), "private payload");
  const details = storageFailureDetails(error)!;
  assert.deepEqual(details.cleanup, { code: "EACCES", temp_retained: true });
  assert.ok(Object.isFrozen(details)); assert.ok(Object.isFrozen(details.cleanup));
  assert.equal(Reflect.set(details, "code", "private"), false);
  assert.equal(Reflect.set(details.cleanup!, "code", "private"), false);
  assert.doesNotMatch(JSON.stringify(details), /private|secret|account|\\|\.tmp/);
  assert.equal(storageFailureDetails({ ...error, storage: details }), undefined);
});

test("unknown error codes stay private and safe target templates never contain session identifiers", async t => {
  const root = await temporaryDirectory("whale-atomic-write-");
  const file = join(root, "sessions", "private-session", "knowledge", "state.json");
  await real.mkdir(join(root, "sessions", "private-session", "knowledge"), { recursive: true });
  const errors = [failure("PRIVATE_TOKEN"), failure("EIO")];
  let attempt = 0;
  const waits = mockIO(t, { rename: async () => { throw errors[attempt++]; } });
  for (const error of errors) await assert.rejects(atomic(file, "private payload"), actual => actual === error);
  const details = errors.map(error => storageFailureDetails(error)!);
  assert.deepEqual(waits, []);
  assert.equal(details[0].code, "IO_ERROR");
  assert.equal(details[0].target, "sessions/<session>/knowledge/state.json");
  assert.equal(details[0].target_id, details[1].target_id);
  assert.doesNotMatch(JSON.stringify(details), /private|PRIVATE_TOKEN/);
  assert.equal(storageFailureDetails(null), undefined);
  assert.equal(storageFailureDetails("private"), undefined);
});

test("captured storage details survive logger and archive serialization while forged Error properties are ignored", async t => {
  const f = await fixture(), error = failure("EIO", "synthetic failure at " + f.file);
  mockIO(t, { rename: async () => { throw error; } });
  await assert.rejects(atomic(f.file, "private payload"), actual => actual === error);
  const storage = storageFailureDetails(error)!;
  const forged = Object.assign(Error("ordinary error"), { storage: { operation: "atomic_write", target: "private path" } });
  const snapshot = diagnosticSnapshot({ error, forged });
  assert.deepEqual(snapshot.error.storage, storage);
  assert.equal(snapshot.forged.storage, undefined);
  const logger = new Logger(join(f.root, "logs"));
  logger.warn("storage diagnostic", { error, forged });
  const line = logger.lines.at(-1)!;
  const logged = JSON.parse(line.slice(line.indexOf("{")));
  assert.deepEqual(logged.error.storage, storage);
  assert.equal(logged.forged.storage, undefined);
  assert.ok(Object.isFrozen(storage));
  assert.equal(Reflect.set(storage, "target", "private path"), false);
  assert.doesNotMatch(JSON.stringify(logged.error.storage), /private|\\|\.tmp/);
  assert.equal(storageFailureDetails(forged), undefined);
});

async function episodeTail(lastLine: string) {
  const root = await temporaryDirectory("whale-episode-tail-");
  const warnings: string[] = [], recorded: string[] = [];
  const memory = new Memory(root, {
    info() {}, warn(message: string) { warnings.push(message); },
  } as unknown as Logger);
  await memory.init();
  const event = { session: "one", type: "message", role: "user", id: "next", text: "下一条" };
  const folder = join(memory.sessionDir("one"), "episodes");
  await real.mkdir(folder, { recursive: true });
  const file = join(folder, new Date().toISOString().slice(0, 7) + ".jsonl");
  const original = JSON.stringify({ ...event, id: "first", text: "第一条" }) + "\n" + lastLine;
  await real.writeFile(file, original);
  memory.onChange = (name, row) => { if (name === "memory/recorded") recorded.push(row.id); };
  return { file, original, event, memory, warnings, recorded };
}

for (const persisted of [false, true]) {
  test(`a failed separator append preserves the complete JSONL tail on retry (persisted=${persisted})`, async t => {
    const f = await episodeTail(JSON.stringify({ session: "one", type: "message", id: "last", text: "完整的末条" }));
    const error = failure("EIO");
    let injected = false;
    mockIO(t, {
      appendFile: async (path: string, data: string) => {
        if (!injected && path === f.file && data === "\n") {
          injected = true;
          if (persisted) await real.appendFile(path, data);
          throw error;
        }
        return real.appendFile(path, data);
      },
    });
    await assert.rejects(f.memory.appendEvent(f.event, { once: true }), actual => actual === error);
    assert.equal(await real.readFile(f.file, "utf8"), f.original + (persisted ? "\n" : ""));
    assert.deepEqual(f.recorded, []);
    assert.deepEqual(f.warnings, []);
    await f.memory.appendEvent(f.event, { once: true });
    await f.memory.appendEvent(f.event, { once: true });
    assert.deepEqual((await f.memory.readSession("one")).map(row => row.id), ["first", "last", "next"]);
    assert.deepEqual(f.recorded, ["next"]);
  });
}

test("only a malformed JSONL tail is repaired, and failed repair never appends a new event", async t => {
  const f = await episodeTail('{"id":"partial');
  const error = failure("ENOSPC");
  let injected = false;
  mockIO(t, {
    rename: async (from: string, to: string) => {
      if (to === f.file && !injected) { injected = true; throw error; }
      return real.rename(from, to);
    },
  });
  await assert.rejects(f.memory.appendEvent(f.event), actual => actual === error);
  assert.equal(await real.readFile(f.file, "utf8"), f.original);
  assert.deepEqual(f.recorded, []);
  await f.memory.appendEvent(f.event);
  assert.deepEqual((await f.memory.readSession("one")).map(row => row.id), ["first", "next"]);
  assert.deepEqual(f.recorded, ["next"]);
  assert.equal(f.warnings.filter(line => line === "修复 JSONL 尾部").length, 1);
});

test("queued event writes remain ordered while replacement retries and never repeat the append", async t => {
  const root = await temporaryDirectory("whale-atomic-write-");
  const memory = new Memory(root, { info() {}, warn() {} } as unknown as Logger);
  await memory.init();
  let ready!: () => void, release!: () => void;
  const waiting = new Promise<void>(resolve => { ready = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  t.after(() => release());
  let appends = 0, indexAttempts = 0;
  mockIO(t, {
    appendFile: async (...args: any[]) => { appends++; return real.appendFile(...args); },
    rename: async (from: string, to: string) => {
      if (to === join(root, "index.json") && ++indexAttempts === 1) throw failure("EPERM");
      return real.rename(from, to);
    },
  }, async () => { ready(); await gate; });
  const first = memory.appendEvent({ session: "one", id: "first", type: "message", role: "user", text: "first" });
  const second = memory.appendEvent({ session: "one", id: "second", type: "message", role: "user", text: "second" });
  await waiting;
  assert.equal(appends, 1);
  assert.deepEqual((await memory.readSession("one")).map(row => row.id), ["first"]);
  release(); await Promise.all([first, second]); await memory.queue;
  assert.equal(appends, 2); assert.equal(indexAttempts, 3);
  assert.deepEqual((await memory.readSession("one")).map(row => row.id), ["first", "second"]);
  assert.deepEqual((await real.readdir(root)).filter((name: string) => name.endsWith(".tmp")), []);
});

test("failed queued writes log safe details once and later writes continue even when logging fails", async t => {
  const f = await fixture(), error = failure("EIO"), messages: any[] = [];
  const memory = new Memory(f.root, { warn(...args: any[]) { messages.push(args); throw Error("logger failed"); } } as unknown as Logger);
  let invocations = 0, attempts = 0;
  mockIO(t, { rename: async (from: string, to: string) => {
    if (++attempts === 1) throw error;
    return real.rename(from, to);
  } });
  const first = memory.serial(async () => { invocations++; await atomic(f.file, "first"); });
  const rejected = assert.rejects(first, actual => actual === error);
  const second = memory.serial(async () => { invocations++; await atomic(f.file, "second"); });
  await Promise.all([rejected, second]); await memory.queue;
  assert.equal(invocations, 2); assert.equal(attempts, 2);
  assert.equal(await real.readFile(f.file, "utf8"), "second");
  assert.equal(messages.length, 1);
  assert.equal(messages[0][0], "文件原子写入失败");
  assert.deepEqual(messages[0][1], { storage: storageFailureDetails(error) });
  assert.deepEqual(await real.readdir(f.root), [basename(f.file)]);
});
