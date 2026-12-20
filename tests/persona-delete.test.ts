/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { boot } from "../core/index.ts";
import { diarySourceRevision } from "../core/memory-diary.ts";
import { collectTimes } from "../core/time.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

async function fixture(t: TestContext, channels = {}) {
  const root = await temporaryDirectory("whale-persona-delete-");
  const file = join(root, "config/config.json");
  const original = {
    web: { port: 0, open_browser_on_start: false }, log: { level: "error" },
    memory: { root: "memory" },
    providers: [{ id: "test", base_url: "https://unused.invalid/v1", api_key: "synthetic-key" }],
    models: [{ id: "chat", type: "chat", model: "test", name: "Test", enabled: true,
      provider: "test", context_window: 32000 }],
    model_bindings: { chat: "chat" },
    channels: { web: { persona: "one", permission: "off" }, ...channels },
    personas: {
      one: { name: "甲", file: "memory/personas/one.md", permission: "off" },
      two: { name: "乙", file: "extra.md", permission: "ask", model: "chat" },
    },
  };
  await mkdir(join(root, "config"));
  await writeFile(file, JSON.stringify(original));
  await writeFile(join(root, "extra.md"), "合成人格乙的正文");
  const requests: any[] = [];
  let app: any, origin: string, cookie: string;
  t.after(async () => { await app?.close(); });
  async function start() {
    app = await boot(root);
    app.llm.chat = async (input: any) => {
      requests.push(input.messages);
      return { text: "合成回复", toolCalls: [], usage: { prompt_tokens: 32, completion_tokens: 4 } };
    };
    origin = "http://127.0.0.1:" + app.web.server.address().port;
    const login = await fetch(origin + "/api/login", { method: "POST", body: "{}" });
    assert.equal(login.status, 200);
    cookie = login.headers.get("set-cookie")!.split(";")[0];
    await login.json();
  }
  await start();
  async function request(path: string, data?: any, expected: number | null = 200, authenticated = true) {
    const res = await fetch(origin + path, {
      headers: { origin, "content-type": "application/json", ...(authenticated && { cookie }) },
      ...(data !== undefined && { method: "POST", body: JSON.stringify(data) }),
    });
    const result: any = await res.json();
    if (expected === null) return res.status;
    assert.equal(res.status, expected, path + " " + (result.error ?? ""));
    return result;
  }
  const confirmation = async (id: string) => ({
    id, configRevision: (await request("/api/model-config")).revision,
    revision: (await request("/api/persona?id=" + id)).revision, confirmed: true,
  });
  const remove = (data: any, status = 200) => request("/api/persona/delete", data, status);
  return { root, file, original, requests, request, confirmation, remove, get app() { return app; },
    async restart() { await app.close(); await start(); } };
}

async function memoryBytes(root: string) {
  const base = join(root, "memory");
  const bytes = new Map<string, Buffer>();
  for (const entry of await readdir(base, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    bytes.set(file, await readFile(file));
  }
  return bytes;
}

test("deleting a previously active persona leaves memory byte-identical and the same conversation usable after restart", async t => {
  const f = await fixture(t);
  const { app, request, confirmation } = f;
  const id = (await request("/api/session/current", { create: true })).id;
  const activate = async (id: string, name: string) => {
    const file = await request("/api/persona?id=" + id);
    await request("/api/persona/config", { ...file, name, activate: true,
      configRevision: app.modelConfig.snapshot().revision });
  };
  await activate("two", "乙");
  await app.memoryEngine.saveLocalFacts(id, "合成偏好：喜欢蓝色");
  await app.memoryAdmin.saveFacts({ text: "共享合成事实", revision: (await app.memoryAdmin.facts()).revision });
  await app.sessions.chat(id, "合成暗号：潮汐", () => {});
  const rows = await app.memoryEngine.contextRows(id);
  await app.memoryEngine.commitDiary(id, {
    version: 1, id: "example", session: id, scope: "session", text: "合成日记：约好周末见",
    source_ids: rows.map((r: any) => r.id), source_revision: diarySourceRevision(rows),
    created_at: "2026-12-01T00:00:00Z", ...collectTimes(undefined, rows),
  });
  await app.sessions.chat(id, "记得带望远镜", () => {});
  await activate("one", "甲");
  const historyPath = "/api/session?id=" + id;
  const before = await request(historyPath);
  assert.equal(before.at(-1).persona_name, "乙");
  const memory = await memoryBytes(f.root);
  const payload = await confirmation("two");
  const config = await f.remove(payload);
  assert.equal(config.activePersona, "one");
  assert.deepEqual(config.personas.map((p: any) => p.id), ["one"]);
  assert.ok(!JSON.stringify(config).includes("synthetic-key"));
  assert.deepEqual(await memoryBytes(f.root), memory);
  assert.equal(await readFile(join(f.root, "extra.md"), "utf8"), "合成人格乙的正文");
  assert.deepEqual(await request(historyPath), before);
  assert.equal((await request("/api/session/current")).id, id);
  assert.equal(f.requests.length, 2);
  await f.restart();
  assert.deepEqual(await request("/api/model-config"), config);
  assert.deepEqual(await request(historyPath), before);
  assert.equal((await request("/api/session/current")).id, id);
  assert.equal((await f.app.memoryEngine.state(id)).diaries[0].text, "合成日记：约好周末见");
  assert.deepEqual((await f.app.memoryAdmin.catalog()).sessions.items.find((x: any) => x.id === id).last_persona,
    { id: "two", name: "乙" });
  await f.app.sessions.chat(id, "继续聊天", () => {});
  assert.equal(f.requests.length, 3);
  assert.match(JSON.stringify(f.requests[2]), /记得带望远镜/);
  assert.match(JSON.stringify(f.requests[2]), /喜欢蓝色/);
  assert.doesNotMatch(JSON.stringify(f.requests[2]), /合成人格乙的正文/);
  const after = await request(historyPath);
  assert.deepEqual(after.slice(0, before.length), before);
  assert.equal(after.at(-1).persona_name, "甲");
});

test("delete requires login, explicit confirmation and current prompt and config revisions", async t => {
  const f = await fixture(t);
  const payload = await f.confirmation("two");
  await f.request("/api/persona/delete", payload, 401, false);
  for (const confirmed of [undefined, false, "true"]) await f.remove({ ...payload, confirmed }, 400);
  await f.remove({ ...payload, id: "missing" }, 404);
  await f.remove({ ...payload, configRevision: "stale" }, 409);
  await f.remove({ ...payload, revision: undefined }, 409);
  await f.remove(await f.confirmation("one"), 409);
  await writeFile(join(f.root, "extra.md"), "其他窗口的新版");
  await f.remove(payload, 409);
  assert.deepEqual(JSON.parse(await readFile(f.file, "utf8")), f.original);
  const latest = await f.confirmation("two");
  const send = () => f.request("/api/persona/delete", latest, null);
  assert.deepEqual((await Promise.all([send(), send()])).sort(), [200, 409]);
  await f.remove(await f.confirmation("one"), 409);
  assert.deepEqual(JSON.parse(await readFile(f.file, "utf8")),
    { ...f.original, personas: { one: f.original.personas.one } });
  assert.deepEqual(await readdir(join(f.root, "config")).then(files => files.filter(name => name.endsWith(".tmp"))), []);
});

test("deleting a same-name persona cannot remove the shared prompt or restore the entry from a stale save", async t => {
  const f = await fixture(t);
  const disk = { ...f.original, personas: { ...f.original.personas, two: { ...f.original.personas.one } } };
  await writeFile(f.file, JSON.stringify(disk));
  const target = await f.confirmation("two");
  const { prompt } = await f.request("/api/persona?id=one");
  const config = await f.remove(target);
  assert.equal(config.personas[0].id, "one");
  assert.equal((await f.request("/api/persona?id=one")).prompt, prompt);
  await f.request("/api/persona/config", { ...target, name: "旧窗口", prompt }, 409);
  assert.deepEqual(await f.request("/api/model-config"), config);
});

test("fixed channel configuration, including account settings, cannot be silently broken", async t => {
  const f = await fixture(t, { first: { persona: "two" }, second: { accounts: { local: { persona: "two" } } } });
  assert.match((await f.remove(await f.confirmation("two"), 409)).error, /渠道/);
  const disk = JSON.parse(await readFile(f.file, "utf8"));
  delete disk.channels.first;
  await writeFile(f.file, JSON.stringify(disk));
  assert.match((await f.remove(await f.confirmation("two"), 409)).error, /渠道/);
  assert.deepEqual(JSON.parse(await readFile(f.file, "utf8")), disk);
});

test("deletion rechecks live channels and maintenance and leaves pending diary work intact", async t => {
  const f = await fixture(t);
  const { channels, sessions, memoryEngine } = f.app;
  const payload = await f.confirmation("two");
  const fixed = channels.register({ id: "fixture", account: "fixed", persona: "two", async send() {} });
  const follow = channels.register({ id: "fixture", account: "follow", personaMode: "active", async send() {} });
  assert.match((await f.remove(payload, 409)).error, /渠道/);
  assert.equal(fixed.currentPersona(), "two");
  fixed.dispose();
  sessions.memoryMaintenance = true;
  await f.remove(payload, 409);
  sessions.memoryMaintenance = false;
  sessions.locks.add("in-flight");
  await f.remove(payload, 409);
  sessions.locks.delete("in-flight");
  const job = { persona: "two", scope: "session", phase: "budget", tail: "tail",
    waitDay: new Date().toISOString().slice(0, 10), connection: "f".repeat(64) };
  await memoryEngine.saveDiaryJob("pending", job);
  sessions.diaries.start("pending");
  await sessions.diaries.wait("pending");
  assert.match((await f.remove(payload, 409)).error, /日记/);
  assert.deepEqual((await memoryEngine.state("pending")).diary_job, job);
  await sessions.diaries.cancel("pending");
  await memoryEngine.saveDiaryJob("pending", undefined);
  await f.remove(payload);
  assert.equal(follow.currentPersona(), "one");
  follow.dispose();
  assert.equal(f.requests.length, 0);
});
