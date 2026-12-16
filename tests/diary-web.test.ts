/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { boot } from "../core/index.ts";
import { diarySourceRevision, type DiaryEntry } from "../core/memory-diary.ts";
import { collectTimes } from "../core/time.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

async function fixture(t: TestContext) {
  const root = await temporaryDirectory("whale-diary-web-");
  let app: any;
  t.after(async () => { if (app) await app.close(); });
  await mkdir(join(root, "config"));
  await writeFile(join(root, "config", "config.json"), JSON.stringify({
    web: { host: "127.0.0.1", port: 0, password: "synthetic-test-password" },
    log: { level: "error" },
    providers: [{ id: "synthetic", name: "Synthetic", enabled: true, protocol: "openai-compatible",
      base_url: "http://127.0.0.1:1/v1", api_key: "", timeout_seconds: 2 }],
    models: [{ id: "synthetic-chat", name: "Synthetic chat", model: "synthetic-chat", provider: "synthetic",
      type: "chat", enabled: true, context_window: 262144, parameters: { max_tokens: 1024 } }],
    model_bindings: { chat: "synthetic-chat" },
    personas: { synthetic: { name: "合成人格", file: "memory/personas/synthetic.md", model: "synthetic-chat", permission: "off" } },
    channels: { web: { persona: "synthetic", permission: "off" } },
    memory: { root: "memory", diary_enabled: true, compression_trigger_percent: 80, compression_target_percent: 50 },
  }));
  app = await boot(root);
  const requests: any[] = [];
  app.llm.chat = async (request: any) => {
    requests.push(structuredClone(request.messages));
    return { text: "合成回复", toolCalls: [], finish_reason: "stop", usage: { prompt_tokens: 50, completion_tokens: 10 } };
  };
  app.modelConfig.listModels = async () => { throw Error("Configured capacity must not call model discovery"); };
  await app.memory.saveSessionMeta("one", { name: "合成日记会话", context: { diary_enabled: true } });
  for (let i = 0; i < 3; i++) await app.memory.appendEvent({ session: "one", type: "message",
    role: i % 2 ? "assistant" : "user", text: `SYNTHETIC_RAW_${i}_ONLY`, ts: `2026-10-0${i + 1}T00:00:00Z` });
  const rows = await app.memory.readSession("one");
  const entry: DiaryEntry = { version: 1, id: "synthetic-diary", session: "one", scope: "session",
    text: "我记下了合成对话中的共同结论，仍需在后续交流中核实。", source_ids: rows.slice(0, 2).map((row: any) => row.id),
    source_revision: diarySourceRevision(rows.slice(0, 2)), created_at: "2026-11-08T00:00:00Z",
    ...collectTimes(undefined, rows.slice(0, 2)), model: "synthetic-chat" };
  await app.memoryEngine.commitDiary("one", entry);
  await app.memoryEngine.settings("one", { ...(await app.memoryEngine.state("one")).settings, recall_tokens: 0 }, []);
  const url = "http://127.0.0.1:" + app.web.server.address().port;
  const login = await fetch(url + "/api/login", { method: "POST", body: JSON.stringify({ password: "synthetic-test-password" }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const get = (path: string) => fetch(url + path, { headers: { Cookie: cookie } });
  const post = (path: string, body: any, headers: Record<string, string> = {}) => fetch(url + path, {
    method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  return { root, app, requests, rows, entry, url, get, post };
}

async function setDiaryGeneration(f: Awaited<ReturnType<typeof fixture>>, enabled: boolean, historyEnabled = true) {
  const response = await f.post("/api/session/context", { id: "one", context: {
    diary_enabled: enabled, history_enabled: historyEnabled, include_facts: true, history_scope: "session",
    compression_trigger_percent: 80, compression_target_percent: 50,
  } });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}

async function budgetSession(f: Awaited<ReturnType<typeof fixture>>, id: string, enabled = false) {
  await f.app.memory.saveSessionMeta(id, { context: { diary_enabled: enabled } });
  const read = async () => {
    const response = await f.get("/api/session/context?id=" + encodeURIComponent(id));
    assert.equal(response.status, 200);
    return response.json();
  };
  const post = (diary_enabled: boolean, diary_budget?: unknown) => f.post("/api/session/context", {
    id, context: { diary_enabled, history_enabled: true, include_facts: true, history_scope: "session",
      compression_trigger_percent: 80, compression_target_percent: 50 },
    ...(diary_budget === undefined ? {} : { diary_budget }),
  });
  const save = async (on: boolean, budget?: unknown) => {
    const response = await post(on, budget);
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  return { read, post, save };
}

test("HTTP first activation prompts for a daily diary budget and refuses absent or invalid choices without changes", async t => {
  const f = await fixture(t), session = await budgetSession(f, "new");
  const initial = await session.read();
  assert.equal(initial.policy.diary_enabled, false);
  assert.equal(initial.diary.budget_choice_required, true);
  assert.equal(initial.diary.daily_memory_tokens, 500000);
  assert.equal(initial.diary.budget_used, 0);
  assert.equal((await session.save(false)).diary.budget_choice_required, true, "saving while off needs no choice");
  const before = await f.app.memoryEngine.state("new");
  for (const invalid of [undefined, null, {}, { daily_memory_tokens: 20000 }, { unlimited_memory_tokens: "true" },
    ...[0, -1, 1.5, "5000", 10000001].map(daily_memory_tokens => ({ daily_memory_tokens, unlimited_memory_tokens: false }))]) {
    const refused = await session.post(true, invalid);
    assert.equal(refused.status, 400, JSON.stringify(invalid));
    const { error } = await refused.json();
    assert.match(error, /首次开启自动日记.*限额.*1–10000000.*不限额.*token/);
  }
  const after = await session.read();
  assert.equal(after.policy.diary_enabled, false);
  assert.equal(after.diary.budget_choice_required, true);
  assert.deepEqual(await f.app.memoryEngine.state("new"), before);
  assert.equal(f.requests.length, 0);
});

test("HTTP first activation persists explicit limits and unlimited use across toggles for each selected archive", async t => {
  const f = await fixture(t), other = await f.app.memoryEngine.state("one");
  for (const limit of [1, 20000, 500000, 10000000, undefined]) {
    const id = "budget-" + (limit ?? "unlimited"), session = await budgetSession(f, id);
    const choice = limit === undefined ? { unlimited_memory_tokens: true }
      : { daily_memory_tokens: limit, unlimited_memory_tokens: false };
    const saved = await session.save(true, choice);
    assert.equal(saved.policy.diary_enabled, true);
    assert.equal(Object.hasOwn(saved.policy, "diary_budget"), false);
    assert.equal(saved.diary.budget_choice_required, undefined);
    assert.equal(saved.diary.budget_unlimited, limit === undefined ? true : undefined);
    assert.equal(saved.diary.budget_remaining, limit ?? Number.MAX_SAFE_INTEGER);
    assert.equal(saved.diary.budget_used, 0);
    const { settings } = await f.app.memoryEngine.state(id);
    assert.equal(settings.memory_budget_selected, true);
    assert.equal(settings.daily_memory_tokens, limit ?? 500000);
    assert.equal(settings.unlimited_memory_tokens, limit === undefined);
    assert.equal((await session.save(false)).diary.budget_choice_required, undefined);
    await session.save(true);
    assert.deepEqual((await session.read()).diary, saved.diary);
    assert.deepEqual((await f.app.memoryEngine.state(id)).settings, settings);
  }
  assert.deepEqual(await f.app.memoryEngine.state("one"), other);
  assert.equal(f.requests.length, 0);
});

test("only the unmarked former default becomes 500k, preserving today's reservations and disabled or custom limits", async t => {
  const f = await fixture(t);
  for (const [limit, effective] of [[0, 0], [20000, 500000], [19999, 19999], [20001, 20001]]) {
    const id = "legacy-" + limit, session = await budgetSession(f, id, true);
    // Persist the pre-selection settings shape, with no new marker and no earlier diary or usage.
    const old = await f.app.memoryEngine.state(id);
    old.settings.daily_memory_tokens = limit;
    old.daily = { day: new Date().toISOString().slice(0, 10), reserved: 1000 };
    delete old.settings.memory_budget_selected;
    const directory = join(f.app.memory.sessionDir(id), "knowledge");
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "state.json"), JSON.stringify(old));
    const original = await session.read();
    assert.equal(original.diary.budget_choice_required, undefined);
    assert.equal(original.diary.daily_memory_tokens, effective);
    assert.equal(original.diary.budget_used, 1000);
    assert.deepEqual(JSON.parse(await readFile(join(directory, "state.json"), "utf8")), JSON.parse(JSON.stringify(old)));
    const saved = await session.save(true);
    assert.equal(saved.policy.diary_enabled, true);
    const remaining = Math.max(0, effective - 1000);
    assert.equal(saved.diary.budget_remaining, remaining);
    assert.equal(saved.diary.budget_unlimited, undefined);
    assert.deepEqual((await f.app.memoryEngine.state(id)).settings, { ...old.settings, daily_memory_tokens: effective,
      ...(limit === 20000 ? { memory_budget_selected: false } : {}) });
    assert.equal((await session.save(false)).diary.budget_choice_required, undefined);
    assert.equal((await session.save(true)).diary.budget_remaining, remaining);
  }
  assert.equal(f.requests.length, 0);
});

test("a stale initial selection cannot overwrite another tab's stop or a manual cap", async t => {
  const f = await fixture(t), session = await budgetSession(f, "tabs");
  assert.equal((await session.read()).diary.budget_choice_required, true);
  const engine = f.app.memoryEngine;
  for (const amount of [0, 20000]) {
    await engine.updateMemoryBudget("tabs", { daily_memory_tokens: amount });
    const initial = { daily_memory_tokens: 500000, unlimited_memory_tokens: false, initial_selection: true };
    assert.equal((await session.post(true, initial)).status, 400);
    await assert.rejects(engine.updateMemoryBudget("tabs", initial, true), /其他页面/);
    const current = await session.read();
    assert.equal(current.diary.daily_memory_tokens, amount);
    assert.equal(current.policy.diary_enabled, false);
  }
});

test("legacy summary allowance and the preselected diary amount stay separate", async t => {
  const f = await fixture(t);
  for (const amount of [20000, 500000]) {
    const id = "legacy" + amount, session = await budgetSession(f, id);
    const engine = f.app.memoryEngine;
    await engine.reserveConsolidation(id, 120);
    await f.app.memory.saveSessionMeta(id, { context: { memory_mode: "legacy" } });
    const old = await session.read();
    assert.equal(old.diary.daily_memory_tokens, 20000);
    assert.equal(old.diary.budget_choice_required, true);
    assert.equal(await engine.reserveConsolidation(id, 20000), false);
    const changed = await session.save(true, { daily_memory_tokens: amount, unlimited_memory_tokens: false, initial_selection: true });
    assert.equal(changed.diary.budget_remaining, amount - 120);
    assert.equal((await session.read()).diary.daily_memory_tokens, amount);
  }
});

test("the context form edits an enabled archive's guard without changing other settings or resetting usage", async t => {
  const f = await fixture(t), session = await budgetSession(f, "change", true);
  const engine = f.app.memoryEngine, before = await engine.state("one");
  await engine.reserveConsolidation("change", 1234);
  const limit = (daily_memory_tokens: number) => ({ daily_memory_tokens, unlimited_memory_tokens: false });
  assert.equal((await session.save(true, limit(20000))).diary.budget_remaining, 18766);
  assert.equal((await session.save(true)).diary.daily_memory_tokens, 20000);
  assert.equal((await session.save(true, limit(0))).diary.budget_remaining, 0);
  assert.equal((await session.save(true, { unlimited_memory_tokens: true })).diary.budget_unlimited, true);
  assert.equal((await session.save(true, limit(500000))).diary.budget_remaining, 498766);
  for (const invalid of [null, {}, limit(-1), limit(10000001), { unlimited_memory_tokens: "true" }])
    assert.equal((await session.post(true, invalid)).status, 400);
  assert.equal((await session.read()).diary.budget_remaining, 498766);
  assert.deepEqual(await engine.state("one"), before);
  assert.equal(f.requests.length, 0);
});

test("explicit draft discovery refreshes context metadata without applying draft capacity", async t => {
  const f = await fixture(t);
  const configBefore = await readFile(join(f.root, "config/config.json"), "utf8");
  f.app.sessions.modelLimits.set("stale", { value: null, until: Date.now() + 60000 });
  f.app.modelConfig.listDraftModels = async () => ({ details: [{ id: "synthetic-chat", context_window: 1048576 }] });
  assert.equal((await f.post("/api/model-config/models/draft", { provider: {} })).status, 200);
  assert.equal(f.app.sessions.modelLimits.size, 0);
  const status = await (await f.get("/api/session/context?id=one")).json();
  assert.equal(status.model.context_window, 262144);
  assert.equal(status.model.limit_source, "configured");
  assert.equal(await readFile(join(f.root, "config/config.json"), "utf8"), configBefore);
  assert.equal(f.requests.length, 0);
});

test("diary truncation retry is a session-only boolean and defaults to the original policy shape", async t => {
  const f = await fixture(t);
  const read = async () => (await (await f.get("/api/session/context?id=one")).json()).policy;
  const original = await read();
  assert.equal(Object.hasOwn(original, "diary_retry_on_length"), false);
  const save = (value: unknown) => f.post("/api/session/context", { id: "one",
    context: { ...original, diary_retry_on_length: value } });
  for (const invalid of ["true", "false", 1, 0, null]) {
    const response = await save(invalid);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /重试.*布尔值/);
  }
  assert.deepEqual(await read(), original);
  await f.app.memory.saveSessionMeta("one", { context: { ...original, diary_retry_on_length: "true" } });
  assert.deepEqual(await read(), original, "malformed persisted values cannot authorize a retry");
  assert.equal((await save(true)).status, 200);
  assert.deepEqual(await read(), { ...original, diary_retry_on_length: true });
  const disabled = await f.post("/api/session/context", { id: "one",
    context: { ...original, diary_enabled: false, diary_retry_on_length: true } });
  assert.equal(disabled.status, 200);
  assert.deepEqual(await read(), { ...original, memory_mode: "full", diary_enabled: false, diary_retry_on_length: true });
  await f.app.memory.saveSessionMeta("two", { context: { diary_enabled: true } });
  const other = await (await f.get("/api/session/context?id=two")).json();
  assert.equal(other.policy.diary_retry_on_length, undefined);
  assert.equal((await save(false)).status, 200);
  assert.deepEqual(await read(), original);
  assert.equal((await save(true)).status, 200);
  assert.deepEqual((await setDiaryGeneration(f, true)).policy, original, "omission by an old client disables retries");
  assert.equal(f.requests.length, 0);
});

test("diary HTTP views and explicit resume enforce authentication, origin, session guards and current scope", async t => {
  const f = await fixture(t);
  for (const path of ["/api/memory/summaries", "/api/memory/summary?id=synthetic", "/api/session/context?id=one"])
    assert.equal((await fetch(f.url + path)).status, 401);
  assert.equal((await fetch(f.url + "/api/memory/diary/retry", { method: "POST", body: '{"id":"one"}' })).status, 401);
  await f.app.memoryEngine.pauseDiary("one", "session", "合成暂停原因");
  await f.app.memoryEngine.pauseDiary("one", "persona:other", "其他范围的暂停");
  const listResponse = await f.get("/api/memory/summaries");
  assert.equal(listResponse.status, 200);
  const listed = (await listResponse.json()).items[0];
  assert.equal(listed.mode, "diary"); assert.equal("text" in listed, false);
  const detailResponse = await f.get("/api/memory/summary?id=" + listed.id);
  assert.equal(detailResponse.status, 200);
  const detail = await detailResponse.json();
  assert.equal(detail.text, f.entry.text); assert.deepEqual(detail.source_ids, f.entry.source_ids);
  assert.equal(detail.source_revision, f.entry.source_revision);
  assert.equal((await f.post("/api/memory/diary/retry", { id: "one" }, { Origin: "https://foreign.invalid" })).status, 403);
  for (const guard of ["locks", "blockedSessions", "channelOperations", "memoryMaintenance"]) {
    if (guard === "memoryMaintenance") f.app.sessions.memoryMaintenance = true;
    else if (guard === "channelOperations") f.app.sessions.channelOperations.set("one", 1);
    else f.app.sessions[guard].add("one");
    try {
      const refused = await f.post("/api/memory/diary/retry", { id: "one" });
      assert.equal(refused.status, 400); assert.match((await refused.json()).error, /会话正在处理/);
    } finally {
      if (guard === "memoryMaintenance") f.app.sessions.memoryMaintenance = false;
      else f.app.sessions[guard].delete("one");
    }
  }
  await setDiaryGeneration(f, false);
  const disabled = await f.post("/api/memory/diary/retry", { id: "one" });
  assert.equal(disabled.status, 400); assert.match((await disabled.json()).error, /先启用/);
  assert.equal((await f.app.memoryEngine.state("one")).diary_failures.session.reason, "合成暂停原因");
  await setDiaryGeneration(f, true);
  const resumed = await f.post("/api/memory/diary/retry", { id: "one", scope: "persona:other" });
  assert.equal(resumed.status, 200, await resumed.clone().text());
  const status = await resumed.json();
  assert.equal(status.id, "one"); assert.equal(status.diary.paused, undefined);
  const failures = (await f.app.memoryEngine.state("one")).diary_failures;
  assert.equal(failures.session, undefined); assert.equal(failures["persona:other"].reason, "其他范围的暂停");
  assert.equal(f.requests.length, 0, "viewing or resuming must not generate a diary");
});

test("HTTP generation switch leaves valid diaries available and replacing their source messages", async t => {
  const f = await fixture(t);
  await f.app.memory.currentSession({ id: "one" });
  const before = await f.app.memoryEngine.state("one");
  const status = await setDiaryGeneration(f, false);
  assert.equal(status.policy.diary_enabled, false);
  assert.equal(status.diary.covered_messages, 2);
  assert.equal(status.diary.remaining_messages, 1);
  const listed = (await (await f.get("/api/memory/summaries")).json()).items[0];
  assert.equal(listed.available, true); assert.equal(listed.status, "ready");
  assert.match(listed.status_message, /自动生成开关只控制后续新日记/);
  assert.doesNotMatch(listed.status_message, /普通模式|日记模式|已存档供查看/);
  const detail = await (await f.get("/api/memory/summary?id=" + listed.id)).json();
  assert.equal(detail.available, true); assert.equal(detail.text, f.entry.text);
  assert.equal(detail.source_revision, f.entry.source_revision);
  assert.equal(f.requests.length, 0, "changing generation must not make a model request");
  await f.app.sessions.chat("one", "关闭生成后继续对话", () => {});
  assert.equal(f.requests.length, 1);
  const prompt = JSON.stringify(f.requests[0]);
  assert.ok(prompt.includes(f.entry.text)); assert.match(prompt, /SYNTHETIC_RAW_2_ONLY/);
  assert.doesNotMatch(prompt, /SYNTHETIC_RAW_[01]_ONLY/);
  assert.deepEqual((await f.app.memoryEngine.state("one")).diaries, before.diaries);
  assert.equal((await f.app.memoryEngine.state("one")).usage.memory.requests, 0);
  assert.equal(await f.app.memory.currentSession(), "one");
  await setDiaryGeneration(f, false, false);
  const noHistory = (await (await f.get("/api/memory/summaries")).json()).items[0];
  assert.equal(noHistory.available, false);
  assert.match(noHistory.status_message, /带入历史已关闭/);
  assert.deepEqual((await f.app.memoryEngine.state("one")).diaries, before.diaries);
});

test("HTTP backup restore retains the disabled generation switch and reuses existing diary context", async t => {
  const f = await fixture(t);
  await setDiaryGeneration(f, false);
  await f.app.memoryEngine.pauseDiary("one", "session", "合成暂停留档");
  const originalState = await f.app.memoryEngine.state("one");
  const backupResponse = await f.post("/api/memory/backup", {});
  assert.equal(backupResponse.status, 200);
  const backup = await backupResponse.json();
  await setDiaryGeneration(f, true);
  await f.app.memory.appendEvent({ session: "one", type: "message", role: "user", text: "SYNTHETIC_AFTER_BACKUP" });
  const restore = await f.post("/api/memory/restore", { id: backup.id });
  assert.equal(restore.status, 200, await restore.clone().text());
  const restored = await f.app.memoryEngine.state("one");
  assert.deepEqual(restored.diaries, originalState.diaries);
  assert.deepEqual(restored.diary_failures, originalState.diary_failures);
  assert.equal((await f.app.memory.readSession("one")).length, f.rows.length);
  const preview = await f.get("/api/session/context?id=one");
  assert.equal(preview.status, 200);
  const status = await preview.json();
  assert.equal(status.policy.diary_enabled, false);
  assert.equal(status.diary.count, 1); assert.equal(status.diary.covered_messages, 2);
  assert.equal(status.diary.remaining_messages, 1); assert.equal(status.diary.invalid, 0);
  const listed = (await (await f.get("/api/memory/summaries")).json()).items[0];
  assert.equal(listed.available, true); assert.equal(listed.status, "ready");
  assert.equal(listed.source_revision, f.entry.source_revision);
  assert.equal(f.requests.length, 0);
  await f.app.sessions.chat("one", "继续进行合成测试", () => {});
  assert.equal(f.requests.length, 1, "restored context needs only the ordinary chat request");
  const replay = JSON.stringify(f.requests[0]);
  assert.ok(replay.includes(f.entry.text)); assert.match(replay, /SYNTHETIC_RAW_2_ONLY/);
  assert.doesNotMatch(replay, /SYNTHETIC_RAW_[01]_ONLY|SYNTHETIC_AFTER_BACKUP/);
  const afterChat = await f.app.memoryEngine.state("one");
  assert.deepEqual(afterChat.diaries, originalState.diaries);
  assert.equal(afterChat.usage.memory.requests, 0);
});

async function rewriteBackupState(f: Awaited<ReturnType<typeof fixture>>, backup: string, change: (value: any) => void) {
  const directory = join(f.app.memoryAdmin.backupRoot, backup), path = "sessions/one/knowledge/state.json";
  const statePath = join(directory, "data", ...path.split("/"));
  const state = JSON.parse(await readFile(statePath, "utf8"));
  change(state);
  const content = JSON.stringify(state, null, 2);
  await writeFile(statePath, content);
  const manifestPath = join(directory, "manifest.json"), manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const item = manifest.files.find((entry: any) => entry.path === path);
  item.bytes = Buffer.byteLength(content); item.sha256 = createHash("sha256").update(content).digest("hex");
  manifest.bytes = manifest.files.reduce((sum: number, entry: any) => sum + entry.bytes, 0);
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
}

test("restore rejects malformed diary references before replacing live files and excludes well-formed stale references from context", async t => {
  const f = await fixture(t), backup = await (await f.post("/api/memory/backup", {})).json();
  const statePath = join(f.app.memory.sessionDir("one"), "knowledge", "state.json");
  const before = await readFile(statePath, "utf8");
  await rewriteBackupState(f, backup.id, state => { state.diaries[0].source_ids[0] = "../invalid-source"; });
  const malformed = await f.post("/api/memory/restore", { id: backup.id });
  assert.equal(malformed.status, 400); assert.match((await malformed.json()).error, /日记.*损坏/);
  assert.equal(await readFile(statePath, "utf8"), before);
  assert.equal(f.app.sessions.memoryMaintenance, false);
  // Stale diaries are retained as audit records, so shape-valid stale sources can be restored.
  // Their source revision/membership is checked before any context injection.
  await rewriteBackupState(f, backup.id, state => { state.diaries[0].source_ids[0] = "missing-source"; });
  const stale = await f.post("/api/memory/restore", { id: backup.id });
  assert.equal(stale.status, 200, await stale.clone().text());
  const status = await (await f.get("/api/session/context?id=one")).json();
  assert.equal(status.diary.count, 0); assert.equal(status.diary.invalid, 1);
  assert.equal(status.diary.remaining_messages, 3);
  const listed = (await (await f.get("/api/memory/summaries")).json()).items[0];
  assert.equal(listed.status, "needs_rebuild"); assert.equal(listed.available, false);
  assert.equal(f.requests.length, 0);
});

test("restoring a backup pauses pending diaries without refunding today's work or changing other sessions", async t => {
  const f = await fixture(t), engine = f.app.memoryEngine;
  const day = new Date().toISOString().slice(0, 10);
  const job = { scope: "session", persona: "synthetic", connection: "a".repeat(64), tail: f.rows.at(-1).id };
  await engine.saveDiaryJob("one", { ...job, phase: "ready" });
  await engine.saveDiaryJob("waiting", { ...job, phase: "budget", waitDay: day });
  await engine.saveDiaryJob("inflight", { ...job, phase: "sending" });
  await engine.pauseDiary("one", "persona:another", "保留其他范围的暂停原因");
  await engine.pauseDiary("waiting", "session", "备份中已有的暂停原因");
  const waiting = await engine.state("waiting");
  await engine.reserveConsolidation("one", 300);
  const ticket = await engine.reserveMemoryRequest("inflight", 2500);
  await engine.reserveConsolidation("unrelated", 100);
  const unrelated = await engine.state("unrelated");
  const backup = await (await f.post("/api/memory/backup", {})).json();

  await engine.saveDiaryJob("one");
  await engine.saveDiaryJob("inflight");
  await engine.reserveConsolidation("one", 5000);
  await engine.reserveConsolidation("waiting", 800);
  await engine.settleMemoryRequest("inflight", ticket, { prompt_tokens: 100, completion_tokens: 20 });
  await engine.reserveConsolidation("unrelated", 400);
  const restore = await f.post("/api/memory/restore", { id: backup.id });
  assert.equal(restore.status, 200, await restore.clone().text());
  assert.deepEqual(await engine.recoverSummaries(), [], "startup cannot reissue a restored diary request");
  const restored = await engine.state("one");
  assert.match(restored.diary_failures.session.reason, /备份.*暂停/);
  assert.equal(restored.diary_failures["persona:another"].reason, "保留其他范围的暂停原因");
  assert.deepEqual(restored.daily, { day, reserved: 5300 });
  assert.deepEqual(restored.diaries, [f.entry]);
  assert.deepEqual(await f.app.memory.readSession("one"), f.rows);
  const paused = await engine.state("waiting");
  assert.deepEqual(paused.diary_failures, waiting.diary_failures);
  assert.deepEqual(paused.daily, { day, reserved: 800 });
  const inflight = await engine.state("inflight");
  assert.match(inflight.diary_failures.session.reason, /备份.*暂停/);
  assert.deepEqual(inflight.daily, { day, reserved: 2500 }, "keep a higher reservation already in the backup");
  assert.deepEqual(await engine.state("unrelated"), unrelated);
  f.app.sessions.diaries.start("one", undefined, true);
  await f.app.sessions.diaries.wait("one");
  assert.equal(f.requests.length, 0);
});

test("an older diary snapshot keeps today's charge and an existing live pause until explicit recovery", async t => {
  const f = await fixture(t), engine = f.app.memoryEngine;
  const job = { scope: "session", persona: "synthetic", connection: "a".repeat(64),
    tail: f.rows.at(-1).id, phase: "budget", waitDay: "2000-01-01" };
  await engine.saveDiaryJob("one", job);
  const backup = await (await f.post("/api/memory/backup", {})).json();
  await rewriteBackupState(f, backup.id, state => { state.daily = { day: job.waitDay, reserved: 9000 }; });
  await engine.saveDiaryJob("one");
  await engine.reserveConsolidation("one", 700);
  const failure = await engine.pauseDiary("one", "session", "上次请求结果未确认");
  const restore = await f.post("/api/memory/restore", { id: backup.id });
  assert.equal(restore.status, 200, await restore.clone().text());
  const restored = await engine.state("one");
  assert.deepEqual(restored.diary_job, job);
  assert.deepEqual(restored.diary_failures.session, failure);
  assert.deepEqual(restored.daily, { day: new Date().toISOString().slice(0, 10), reserved: 700 });
  assert.deepEqual(await engine.recoverSummaries(), []);
  assert.equal((await f.post("/api/memory/diary/retry", { id: "one" })).status, 200);
  assert.deepEqual(await engine.recoverSummaries(), ["one"]);
  assert.equal(f.requests.length, 0);
});
