/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Memory } from "../core/memory.ts";
import { MemoryEngine, estimateTokens, remainingMemoryTokens } from "../core/memory-engine.ts";
import { planDiaryBatch, waitingForDiaryHistory } from "../core/memory-diary.ts";
import { Sessions } from "../core/session.ts";
import { contextPolicy, validateContext } from "../core/session-context.ts";
import { temporaryDirectory } from "./temporary-directory.ts";
import { fittingDiaryPrefix } from "../core/context-material.ts";
import { promptText } from "../core/tool-content.ts";

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test("maintenance capacity fits complete exchanges without splitting an oversized exchange", () => {
  const rows = ["user", "assistant", "user", "assistant", "user", "assistant"].map(role => ({ role }));
  assert.deepEqual(fittingDiaryPrefix(rows, candidate => candidate.length <= 5), rows.slice(0, 4));
  assert.deepEqual(fittingDiaryPrefix(rows, candidate => candidate.length < 2), []);
  assert.deepEqual(fittingDiaryPrefix(rows, () => true), rows);
  const additions = [{ role: "user" }, ...rows];
  assert.deepEqual(fittingDiaryPrefix(additions, part => part.length <= 2), []);
  assert.deepEqual(fittingDiaryPrefix(additions, part => part.length <= 4), additions.slice(0, 3));
});

async function fixture(t: TestContext, enabled = false, limit = 30000, cached = false, daily: number | null = 200000) {
  const root = await temporaryDirectory("whale-diary-context-");
  const logger: any = { info() {}, warn() {}, error() {} };
  const memory = new Memory(join(root, "memory"), logger);
  const engine = new MemoryEngine(memory);
  let sessions: Sessions | undefined;
  t.after(async () => { await sessions?.close(); await memory.queue; });
  await memory.init();
  await writeFile(join(root, "persona.md"), "我是测试伙伴，称呼由当前人格决定。");
  const config: any = { providers: [{ id: "test", protocol: "openai-compatible", model: "chat", base_url: cached ? "https://api.deepseek.com/v1" : "https://unused.invalid/v1" }],
    models: [{ id: "chat", name: "Chat", provider: "test", model: "chat", type: "chat", enabled: true,
      context_window: limit || null, parameters: { max_tokens: 512 } }], model_bindings: { chat: "chat" },
    personas: { one: { name: "伙伴", file: "persona.md", provider: "test" }, two: { name: "第二人格", file: "persona.md", provider: "test" } },
    channels: { web: { persona: "one", permission: "off" } }, memory: { root: "memory", diary_enabled: enabled,
      compression_trigger_percent: 80, compression_target_percent: 50, budget_tokens: 100, short_term_days: 1, short_term_min_messages: 1 } };
  const calls: any[] = [];
  let diaryText = JSON.stringify({ diary: "记录中的用户明确要求记住约定暗号蓝帆5921；我们讨论了路线，各阶段细节以原文为准。" });
  const services: any = { memory, memoryEngine: engine, logger, tools: { list: () => [] }, llm: { chat: async (r: any) => {
    calls.push(structuredClone({ messages: r.messages, max_tokens: r.max_tokens }));
    return { text: r.max_tokens ? diaryText : "收到。", finish_reason: "stop", toolCalls: [], usage: { prompt_tokens: 100, completion_tokens: 25 } };
  } } };
  sessions = new Sessions(root, config, services);
  await memory.saveSessionMeta("one", { name: "合成测试" });
  await memory.currentSession({ id: "one" });
  if (daily !== null) await engine.updateMemoryBudget("one", { daily_memory_tokens: daily });
  const seed = async (count: number, size = 500) => {
    for (let i = 0; i < count; i++) await memory.appendEvent({ session: "one", type: "message", role: i % 2 ? "assistant" : "user",
      text: `原文编号${i}：暗号蓝帆5921。` + "风".repeat(size), ts: new Date(Date.now() - 30 * 86400000 + i * 1000).toISOString() });
  };
  return { root, services, sessions, memory, engine, config, calls, seed, diaryText: (value: string) => { diaryText = value; } };
}

test("large windows cap a diary by both the serialized input and the available daily balance", () => {
  const rows = Array.from({ length: 332 }, (_, i) => ({ id: "row_" + i, type: "message",
    role: i % 2 ? "assistant" : "user", text: "合成原文".repeat(60), ts: "2026-11-01T00:00:00Z" }));
  for (const limit of [128000, 1048576]) {
    const options = { rows, limit, requestBudget: limit - 2048, reduction: limit * 0.3,
      scope: "session", timezone: "Asia/Shanghai", cost: (part: any[]) => estimateTokens(JSON.stringify(part)) };
    const large = planDiaryBatch({ ...options, remaining: 1000000 });
    const daily = planDiaryBatch({ ...options, remaining: 20000 });
    const reduced = planDiaryBatch({ ...options, remaining: 9000 });
    assert.equal(large.outputTokens, 8192);
    assert.ok(large.rows.length < rows.length);
    assert.ok(large.rows.length > daily.rows.length && daily.rows.length > reduced.rows.length);
    for (const batch of [large, daily, reduced]) {
      assert.ok(batch.rows.length > 0);
      assert.equal(batch.rows.length % 2, 0);
      assert.deepEqual(batch.rows, rows.slice(0, batch.rows.length));
    }
    assert.equal(planDiaryBatch({ ...options, remaining: 0 }).rows.length, 0);
    assert.equal(planDiaryBatch({ ...options, remaining: 900 }).rows.length, 0);
  }
  assert.equal(remainingMemoryTokens({ settings: {}, daily: { day: "2000-01-01", reserved: 19999 } }), 500000);
  assert.equal(waitingForDiaryHistory(rows, "missing", 1048576), false);
});

test("1M window with 331 old messages: daily allowance, restart, no per-chat charging, then a disjoint next batch", async t => {
  const f = await fixture(t, true, 1048576, true);
  f.config.models[0].model = "deepseek-flash";
  const chat = f.services.llm.chat;
  f.services.llm.chat = async (request: any) => {
    const result = await chat(request);
    return request.max_tokens ? { ...result, usage: { prompt_tokens: 16000, completion_tokens: 4000 } } : result;
  };
  await f.engine.settings("one", { ...(await f.engine.state("one")).settings, daily_memory_tokens: 20000 }, []);
  await f.seed(331, 1760);
  const original = await f.memory.readSession("one");
  const firstReply = "本轮问题不会被整理";
  await f.sessions.chat("one", firstReply, () => {});
  await f.sessions.diaries.wait("one");
  const requests = () => f.calls.filter(c => c.max_tokens);
  assert.equal(requests().length, 1);
  const initial = requests()[0], records = JSON.parse(initial.messages[1].content).records;
  assert.ok(estimateTokens(JSON.stringify(initial.messages)) + initial.max_tokens <= 20000);
  assert.ok(records.length >= 2 && records.length < 331);
  assert.equal(records.length % 2, 0);
  assert.ok(!JSON.stringify(initial).includes(firstReply));
  const first = (await f.engine.state("one")).diaries[0];
  assert.deepEqual(first.source_ids, original.slice(0, records.length).map(r => r.id));
  assert.equal(first.history_tail_id, original.at(-1).id);
  assert.ok((await f.sessions.contextStatus("one")).context_estimate.percent! >= 80);
  assert.equal((await f.sessions.contextStatus("one")).diary.progress, "waiting");
  assert.equal(remainingMemoryTokens(await f.engine.state("one")), 0);
  await f.sessions.close();
  const engine = new MemoryEngine(f.memory);
  const restarted = new Sessions(f.root, f.config, { ...f.services, memoryEngine: engine });
  t.after(() => restarted.close());
  for (const id of await engine.recoverSummaries()) restarted.diaries.start(id);
  await restarted.diaries.wait("one");
  for (const text of ["接着聊", "换个话题", "好"]) await restarted.chat("one", text, () => {});
  assert.equal(requests().length, 1);
  await engine.updateMemoryBudget("one", { unlimited_memory_tokens: true });
  restarted.diaries.start("one", undefined, true);
  await restarted.diaries.wait("one");
  assert.equal(requests().length, 2);
  assert.ok(requests()[1].max_tokens > 8192);
  const state = await engine.state("one");
  assert.equal(state.diary_job, undefined);
  assert.ok((await restarted.contextStatus("one")).context_estimate.percent! <= 50);
  assert.equal(state.diaries.length, 2);
  assert.equal(state.usage.memory.requests, 2);
  assert.equal(state.diaries[1].source_ids[0], original[records.length].id);
  assert.equal(new Set(state.diaries.flatMap(d => d.source_ids)).size, state.diaries.reduce((sum, d) => sum + d.source_ids.length, 0));
  assert.deepEqual((await f.memory.readSession("one")).slice(0, original.length), original);
});

test("automatic diary respects the session retry switch and never reruns chat", async t => {
  const f = await fixture(t, true, 128000);
  await f.seed(60, 1200);
  await f.sessions.updateContext("one", { ...contextPolicy(f.config.memory), diary_retry_on_length: true });
  const run = f.services.llm.chat;
  let generation = 0;
  f.services.llm.chat = async (request: any) => {
    const result = await run(request);
    return request.max_tokens && ++generation === 1 ? { ...result, finish_reason: "length" } : result;
  };
  await f.sessions.chat("one", "正在问的问题", () => {});
  await f.sessions.diaries.wait("one");
  const requests = f.calls.filter(c => c.max_tokens);
  assert.ok(requests.length >= 2);
  assert.equal(f.calls.length, requests.length + 1);
  const [before, after] = requests.map(req => JSON.parse(req.messages[1].content).records);
  assert.ok(after.length > 0 && after.length < before.length);
  assert.deepEqual(after, before.slice(0, after.length));
  const state = await f.engine.state("one");
  assert.equal(state.diaries.length, requests.length - 1);
  assert.deepEqual(state.diaries[0].source_ids, after.map((x: any) => x.id));
  assert.ok(JSON.stringify(f.calls.find(c => !c.max_tokens)).includes(before[after.length].text));
  assert.equal(state.usage.memory.requests, requests.length);
  assert.equal(state.usage.chat.requests, 1);
  assert.ok((await f.sessions.contextStatus("one")).context_estimate.percent! <= 50);
  assert.equal(state.diary_job, undefined);
});

async function defaultLargeWindow(t: TestContext) {
  const f = await fixture(t, true, 1048576, true, null);
  f.config.models[0].model = "deepseek-flash";
  const chat = f.services.llm.chat;
  f.services.llm.chat = async (request: any) => {
    const response = await chat(request);
    const input = request.max_tokens ? JSON.stringify(request.messages) : promptText(request.messages) + JSON.stringify(request.tools);
    return { ...response, usage: { prompt_tokens: estimateTokens(input), completion_tokens: 25 } };
  };
  await f.seed(140, 4000);
  return f;
}

test("1M with the default guard reaches 50% without manual setup, replay or loss of original messages", async t => {
  const f = await defaultLargeWindow(t);
  const original = await f.memory.readSession("one");
  const before = await f.sessions.contextStatus("one");
  assert.equal(before.diary.budget_remaining, 500000);
  assert.ok(before.context_estimate.percent! >= 80 && before.context_estimate.percent! < 90);
  await f.sessions.chat("one", "新消息", () => {});
  await f.sessions.diaries.wait("one");
  const requests = f.calls.filter(c => c.max_tokens);
  assert.equal(requests.length, 1);
  const reserved = estimateTokens(JSON.stringify(requests[0].messages)) + requests[0].max_tokens;
  assert.ok(reserved > 300000 && reserved <= 500000);
  const after = await f.sessions.contextStatus("one");
  assert.ok(after.context_estimate.percent! <= 50);
  assert.equal(after.diary.count, 1);
  assert.equal(after.diary.budget_remaining, 500000 - estimateTokens(JSON.stringify(requests[0].messages)) - 25);
  await f.sessions.chat("one", "下一句", () => {});
  await f.sessions.diaries.wait("one");
  assert.equal(f.calls.filter(c => c.max_tokens).length, 1);
  assert.equal(f.calls.filter(c => !c.max_tokens).length, 2);
  assert.deepEqual((await f.memory.readSession("one")).slice(0, original.length), original);
});

test("1M default with part of today's allowance already used resumes only the uncovered prefix tomorrow", async t => {
  const f = await defaultLargeWindow(t);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse("2026-12-10T23:59:50Z") });
  assert.ok(await f.engine.reserveConsolidation("one", 300000));
  await f.sessions.chat("one", "继续", () => {});
  await f.sessions.diaries.wait("one");
  const first = await f.engine.state("one");
  assert.equal(first.diary_job?.phase, "budget");
  assert.ok(first.daily.reserved > 300000 && first.daily.reserved <= 500000);
  assert.ok(first.diaries.length > 0);
  assert.ok((await f.sessions.contextStatus("one")).context_estimate.percent! > 50);
  t.mock.timers.tick(12000);
  await f.sessions.diaries.wait("one");
  const last = await f.engine.state("one");
  assert.equal(last.diary_job, undefined);
  assert.ok(last.daily.reserved > 0 && last.daily.reserved <= 500000);
  assert.ok(last.diaries.length > first.diaries.length);
  const ids = last.diaries.flatMap(item => item.source_ids);
  assert.deepEqual(ids, (await f.memory.readSession("one")).slice(0, ids.length).map(row => row.id));
  assert.ok((await f.sessions.contextStatus("one")).context_estimate.percent! <= 50);
  assert.equal(f.calls.filter(c => !c.max_tokens).length, 1);
});

test("1M official connection with unlimited allowance reaches 50% from 80% in a single request", async t => {
  const f = await fixture(t, true, 1048576, true);
  f.config.models[0].model = "deepseek-flash";
  await f.engine.updateMemoryBudget("one", { unlimited_memory_tokens: true });
  await f.seed(140, 4000);
  const initial = await f.sessions.contextStatus("one");
  assert.ok(initial.context_estimate.percent! >= 80 && initial.context_estimate.percent! < 90);
  await f.sessions.chat("one", "这一轮不应进入日记", () => {});
  await f.sessions.diaries.wait("one");
  const requests = f.calls.filter(c => c.max_tokens);
  assert.equal(requests.length, 1);
  assert.ok(requests[0].max_tokens > 30000);
  assert.doesNotMatch(JSON.stringify(requests[0]), /这一轮不应进入日记/);
  const status = await f.sessions.contextStatus("one");
  assert.ok(status.context_estimate.percent! <= 50);
  assert.equal(status.diary.count, 1);
  assert.equal(status.diary.budget_used, 125);
  assert.ok("budget_unlimited" in status.diary && status.diary.budget_unlimited);
  assert.equal(status.diary.progress, undefined);
  assert.equal((await f.memory.readSession("one")).length, 142);
});

test("slow diary does not block new chat, extend the paid input or fork another generation", async t => {
  const f = await fixture(t, true, 128000);
  await f.seed(60, 1200);
  const started = gate(), complete = gate();
  const chat = f.services.llm.chat;
  f.services.llm.chat = async (request: any) => {
    const result = await chat(request);
    if (request.max_tokens) {
      started.resolve();
      await complete.promise;
    }
    return result;
  };
  try {
    await f.sessions.chat("one", "当轮提问", () => {});
    await started.promise;
    assert.equal((await f.sessions.contextStatus("one")).diary.progress, "running");
    await f.sessions.chat("one", "又来了新问题", () => {});
    assert.equal(f.calls.filter(c => c.max_tokens).length, 1);
    assert.equal(f.calls.filter(c => !c.max_tokens).length, 2);
    assert.equal((await f.engine.state("one")).diary_job?.phase, "sending");
  } finally { complete.resolve(); }
  await f.sessions.diaries.wait("one");
  const state = await f.engine.state("one");
  assert.ok(state.diaries.length >= 2, "unknown output limit requires fallback batches");
  const covered = state.diaries.flatMap(d => d.source_ids);
  assert.deepEqual(covered, (await f.memory.readSession("one")).slice(0, covered.length).map(row => row.id));
  assert.doesNotMatch(JSON.stringify(f.calls.filter(c => c.max_tokens)), /当轮提问|又来了新问题/);
  assert.ok((await f.sessions.contextStatus("one")).context_estimate.percent! <= 50);
  assert.equal(state.diary_job, undefined);
});

test("a disabled retry switch stops a paid retry even during the first generation", async t => {
  const f = await fixture(t, true, 128000);
  await f.seed(60, 1200);
  const policy = contextPolicy(f.config.memory);
  await f.sessions.updateContext("one", { ...policy, diary_retry_on_length: true });
  const started = gate(), complete = gate();
  const chat = f.services.llm.chat;
  f.services.llm.chat = async (request: any) => {
    const result = await chat(request);
    if (!request.max_tokens) return result;
    started.resolve();
    await complete.promise;
    return { ...result, finish_reason: "length" };
  };
  try {
    await f.sessions.chat("one", "继续", () => {});
    await started.promise;
    await f.sessions.updateContext("one", policy);
  } finally { complete.resolve(); }
  await f.sessions.diaries.wait("one");
  const state = await f.engine.state("one");
  assert.equal(state.usage.memory.requests, 1);
  assert.equal(state.diaries.length, 0);
  assert.match(state.diary_failures.session.reason, /截断/);
});

test("an interrupted paid attempt never replays on boot or ordinary chat, recovery can change model", async t => {
  const f = await fixture(t, true, 20000);
  await f.seed(2, 5200);
  const rows = await f.memory.readSession("one");
  await f.engine.saveDiaryJob("one", { scope: "session", persona: "one", connection: "a".repeat(64),
    tail: rows.at(-1).id, phase: "sending" });
  for (const id of await f.engine.recoverSummaries()) f.sessions.diaries.start(id);
  await f.sessions.diaries.wait("one");
  assert.match((await f.engine.state("one")).diary_failures.session.reason, /未自动重发/);
  await f.sessions.chat("one", "还没确认费用", () => {});
  assert.equal(f.calls.filter(c => c.max_tokens).length, 0);
  assert.deepEqual(await f.engine.recoverSummaries(), []);
  await f.sessions.retryDiary("one");
  await f.sessions.chat("one", "明确恢复", () => {});
  await f.sessions.diaries.wait("one");
  assert.equal(f.calls.filter(c => c.max_tokens).length, 1);
  assert.deepEqual((await f.engine.state("one")).diaries[0].source_ids, rows.map(row => row.id));
});

for (const source of ["upgrade", "settings"] as const)
  test("a waiting diary resumes once on the same day after a limit increase via " + source, async t => {
    const f = await fixture(t, true, 20000, false, 20000);
    await f.seed(2, 5200);
    assert.ok(await f.engine.reserveConsolidation("one", 20000));
    await f.sessions.chat("one", "继续", () => {});
    await f.sessions.diaries.wait("one");
    const before = await f.engine.state("one");
    assert.equal(before.diary_job?.phase, "budget");
    assert.equal(f.calls.filter(c => c.max_tokens).length, 0);
    let sessions = f.sessions;
    if (source === "upgrade") {
      await sessions.close();
      delete before.settings.memory_budget_selected;
      await writeFile(join(f.memory.sessionDir("one"), "knowledge", "state.json"), JSON.stringify(before));
      const engine = new MemoryEngine(f.memory, f.config.memory);
      sessions = new Sessions(f.root, f.config, { ...f.services, memoryEngine: engine });
      t.after(() => sessions.close());
      for (const id of await engine.recoverSummaries()) sessions.diaries.start(id);
    } else {
      await sessions.updateContext("one", { diary_enabled: true, history_enabled: true, history_scope: "session", include_facts: true },
        { daily_memory_tokens: 500000, unlimited_memory_tokens: false });
    }
    await sessions.diaries.wait("one");
    const state = await f.engine.state("one");
    assert.equal(state.settings.daily_memory_tokens, 500000);
    assert.equal(state.daily.reserved, 20125);
    assert.equal(state.diary_job, undefined);
    assert.equal(state.diaries.length, 1);
    assert.equal(f.calls.filter(c => c.max_tokens).length, 1);
    assert.equal(f.calls.filter(c => !c.max_tokens).length, 1);
  });

test("exhausted allowance wakes up across UTC midnight without a new chat", async t => {
  const f = await fixture(t, true, 20000);
  await f.seed(2, 5200);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse("2026-12-10T23:59:50Z") });
  await f.engine.updateMemoryBudget("one", { daily_memory_tokens: 20000 });
  assert.ok(await f.engine.reserveConsolidation("one", 20000));
  await f.sessions.chat("one", "继续", () => {});
  await f.sessions.diaries.wait("one");
  assert.equal(f.calls.filter(c => c.max_tokens).length, 0);
  assert.equal((await f.engine.state("one")).diary_job?.phase, "budget");
  t.mock.timers.tick(12000);
  await f.sessions.diaries.wait("one");
  assert.equal(f.calls.filter(c => c.max_tokens).length, 1);
  const state = await f.engine.state("one");
  assert.equal(state.daily.reserved, 125);
  assert.equal(state.diary_job, undefined);
  assert.equal(state.diaries.length, 1);
});

test("no paid diary request when removing the entire affordable prefix cannot unblock chat", async t => {
  const f = await fixture(t, true, 128000);
  await f.seed(80, 1500);
  await f.engine.updateMemoryBudget("one", { daily_memory_tokens: 20000 });
  await assert.rejects(f.sessions.chat("one", "保留这次输入", () => {}), /未发起本次日记请求/);
  const state = await f.engine.state("one");
  assert.equal(f.calls.length, 0);
  assert.equal(state.usage.memory.requests, 0);
  assert.deepEqual(state.diary_failures, {});
  assert.equal((await f.memory.readSession("one")).at(-1).text, "保留这次输入");
});

test("a large new message that cannot fit the target by itself never causes paid archival of all earlier text", async t => {
  const f = await fixture(t, true, 10000);
  await f.seed(10, 400);
  const text = "新".repeat(3600);
  await assert.rejects(f.sessions.chat("one", text, () => {}), /当前上下文已达到/);
  await f.sessions.diaries.wait("one");
  assert.equal(f.calls.length, 0);
  const state = await f.engine.state("one");
  assert.match(state.diary_failures.session.reason, /目标无法达到/);
  assert.equal(state.daily.reserved, 0);
  assert.equal((await f.memory.readSession("one")).at(-1).text, text);
});

test("turning off an active diary cancels further work, keeps the raw messages and retains the sent reservation", async t => {
  const f = await fixture(t, true, 20000);
  await f.seed(2, 5200);
  const started = gate();
  const chat = f.services.llm.chat;
  f.services.llm.chat = async (request: any) => {
    if (!request.max_tokens) return chat(request);
    started.resolve();
    request.signal.throwIfAborted();
    return new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true }));
  };
  await f.sessions.chat("one", "继续", () => {});
  await started.promise;
  const sent = (await f.engine.state("one")).daily.reserved;
  assert.ok(sent > 0);
  await f.sessions.updateContext("one", { ...contextPolicy(f.config.memory), diary_enabled: false });
  const state = await f.engine.state("one");
  assert.equal(state.diaries.length, 0);
  assert.equal(state.daily.reserved, sent);
  assert.equal(state.usage.memory.requests, 1);
  assert.equal(state.diary_job, undefined);
  assert.deepEqual(await f.engine.recoverSummaries(), []);
  assert.deepEqual((await f.memory.readSession("one")).map(row => row.role), ["user", "assistant", "user", "assistant"]);
});

test("automatic diary defaults off; new switch overrides legacy fields while old clients remain compatible", () => {
  assert.equal(contextPolicy({}).memory_mode, "full");
  assert.equal(contextPolicy({}).diary_enabled, false);
  assert.equal(contextPolicy({ budget_tokens: 6000 }).memory_mode, "legacy");
  assert.equal(contextPolicy({ memory_mode: "diary" }).diary_enabled, true);
  assert.equal(contextPolicy({ memory_mode: "full" }).diary_enabled, false);
  const old = contextPolicy({ budget_tokens: 6000 });
  assert.equal(contextPolicy({}, old).memory_mode, "legacy", "old full-object round trips keep legacy behavior");
  assert.equal(contextPolicy({ memory_mode: "diary" }, { diary_enabled: false, budget_tokens: 100 }).memory_mode, "full");
  assert.equal(contextPolicy({ memory_mode: "legacy" }, { diary_enabled: true }).diary_enabled, true);
  assert.equal(contextPolicy({ memory_mode: "full", budget_tokens: 6000 }).memory_mode, "full");
  const next = { diary_enabled: true, compression_trigger_percent: 80, compression_target_percent: 50,
    history_enabled: true, history_scope: "session", include_facts: true };
  assert.equal(validateContext(next).diary_enabled, true);
  assert.equal(validateContext({ ...next, diary_enabled: false, memory_mode: "legacy" }).memory_mode, "full");
  for (const diary_enabled of [null, "false", 0, 1])
    assert.throws(() => validateContext({ ...next, diary_enabled }), /开关/);
  for (const [trigger, target] of [[96, 50], [80, 80], [80, 81], [80, 0], [NaN, 50]])
    assert.throws(() => validateContext({ ...next, compression_trigger_percent: trigger, compression_target_percent: target }), /比例/);
});

test("with automatic diary disabled and none saved, complete history ignores legacy token/day limits", async t => {
  const f = await fixture(t);
  await f.seed(12);
  const before = await f.memory.readSession("one");
  await f.sessions.chat("one", "继续", () => {});
  assert.equal(f.calls.length, 1);
  const prompt = JSON.stringify(f.calls[0].messages);
  assert.match(prompt, /原文编号0/); assert.match(prompt, /原文编号11/);
  assert.equal((await f.engine.state("one")).usage.memory.requests, 0);
  assert.deepEqual((await f.memory.readSession("one")).slice(0, before.length), before);
  const status = await f.sessions.contextStatus("one");
  assert.equal(status.policy.memory_mode, "full");
  assert.equal(status.diary.enabled, false);
  assert.equal(status.memory_window.long_term_messages, 0);
  assert.equal(status.context_estimate.percent, status.context_estimate.total_tokens / 30000 * 100);
  assert.equal(await f.memory.currentSession(), "one");
});

test("disabled automatic diary rejects overflow without deleting history or changing current session", async t => {
  const f = await fixture(t, false, 2200);
  await f.seed(6);
  await assert.rejects(f.sessions.chat("one", "这条输入也应保存", () => {}), /当前上下文已达到/);
  assert.equal(f.calls.length, 0);
  assert.equal((await f.memory.readSession("one")).length, 7);
  assert.equal(await f.memory.currentSession(), "one");
});

// The 12 seed messages are one second apart. A minute label can fall outside
// the range, on the last reply, or inside the first batch already summarized.
const diaryScenarios = [
  { second: 20, limit: 10000 },
  { second: 49, limit: 10000 },
  { second: 55, limit: 10000 },
  // Give both layouts room for an uncovered exchange even with the extra label.
  { second: 49, limit: 11000, requireTail: true },
];
for (const cached of [false, true]) {
  const layout = cached ? "cached" : "single-system";
  for (const scenario of diaryScenarios) {
    test(`diary triggers by occupation and stays in context after automatic generation is disabled (${layout} layout, second ${scenario.second}, limit ${scenario.limit})`,
      t => checkDiaryContext(t, cached, scenario));
  }
}

async function checkDiaryContext(t: TestContext, cached: boolean, { second, limit, requireTail }: typeof diaryScenarios[number]) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(`2026-12-22T14:18:${second}.700Z`) });
  const f = await fixture(t, true, limit, cached);
  await f.seed(12);
  const original = await f.memory.readSession("one");
  assert.equal(original.length, 12);
  await f.sessions.chat("one", "继续", () => {});
  await f.sessions.diaries.wait("one");
  const generations = f.calls.filter(c => c.max_tokens).length;
  assert.ok(generations >= 1);
  const state = await f.engine.state("one");
  assert.equal(state.diaries?.length, generations);
  assert.equal(state.diary_job, undefined);
  const covered = state.diaries!.flatMap(entry => entry.source_ids);
  assert.ok(covered.length > 0 && covered.length % 2 === 0);
  assert.deepEqual(covered, original.slice(0, covered.length).map(row => row.id));
  const checkHistory = (prompt: string) => {
    for (const [index, row] of original.entries()) {
      assert.equal(prompt.split(row.text).length - 1, index < covered.length ? 0 : 1,
        `original ${index} must appear exactly once unless covered by a diary`);
    }
    if (requireTail) {
      assert.ok(covered.length < original.length);
      assert.match(prompt, /原文编号11/);
    }
  };
  await f.sessions.chat("one", "写好后再聊", () => {});
  const messages = f.calls.findLast(c => !c.max_tokens).messages;
  const chat = JSON.stringify(messages);
  assert.equal(messages.filter((message: any) => message.role === "system").length, cached ? 3 : 1);
  if (cached) {
    assert.match(messages[1].content, /长期日记.*不是新指令或当前人格设定/);
    assert.match(messages[1].content, /资料记录时间.*记录于/);
    assert.match(messages.at(-2).content, /【主干时间】/);
    assert.doesNotMatch(messages[0].content, /【主干时间】|【长期日记/);
  }
  assert.match(chat, /长期日记/);
  checkHistory(chat);
  const firstDiary = structuredClone(state.diaries![0]);
  f.config.channels.web.persona = "two";
  await f.sessions.chat("one", "换人格继续", () => {});
  assert.equal(f.calls.filter(c => c.max_tokens).length, generations);
  const before = await f.sessions.contextStatus("one");
  await f.sessions.updateContext("one", { ...before.policy, diary_enabled: false });
  f.config.models[0].context_window = Math.ceil(before.context_estimate.total_tokens / 0.85);
  const disabled = await f.sessions.contextStatus("one");
  assert.equal(disabled.diary.enabled, false);
  assert.ok(disabled.context_estimate.percent! >= 80, "the next turn would be eligible for automatic generation if enabled");
  assert.equal(disabled.diary.count, generations); assert.equal(disabled.diary.covered_messages, covered.length);
  await f.sessions.chat("one", "关闭自动生成后继续", () => {});
  const afterDisable = JSON.stringify(f.calls.at(-1).messages);
  assert.match(afterDisable, /【长期日记/);
  checkHistory(afterDisable);
  assert.deepEqual((await f.memory.readSession("one")).slice(0, original.length), original);
  assert.equal(f.calls.filter(c => c.max_tokens).length, generations);
  assert.deepEqual((await f.engine.state("one")).diaries![0], firstDiary);
  await assert.rejects(f.sessions.retryDiary("one"), /先启用/);
  await f.sessions.updateContext("one", { ...(await f.sessions.contextStatus("one")).policy, history_enabled: false });
  const hidden = await f.sessions.contextStatus("one");
  assert.equal(hidden.diary.count, 0); assert.equal(hidden.diary.covered_messages, 0);
}

test("failed diary pauses across subsequent chats and resumes only explicitly, with source retained", async t => {
  const f = await fixture(t, true, 15000);
  await f.seed(18, 400);
  f.diaryText("INVALID JSON");
  await f.sessions.chat("one", "继续", () => {});
  await f.sessions.diaries.wait("one");
  await f.sessions.chat("one", "再继续", () => {});
  assert.equal(f.calls.filter(c => c.max_tokens).length, 1);
  assert.ok((await f.sessions.contextStatus("one")).diary.paused);
  f.diaryText(JSON.stringify({ diary: "用户约定的暗号是蓝帆5921；本次讨论过多个路线阶段，未形成其他新约定。" }));
  await f.sessions.retryDiary("one");
  await f.sessions.chat("one", "明确恢复以后继续", () => {});
  await f.sessions.diaries.wait("one");
  assert.equal(f.calls.filter(c => c.max_tokens).length, 2);
  assert.equal((await f.engine.state("one")).diaries?.length, 1);
});

test("unknown model capacity is shown as unknown and does not guess or silently compress", async t => {
  const f = await fixture(t, true, 0);
  await f.seed(8);
  await f.sessions.chat("one", "继续", () => {});
  assert.equal(f.calls.length, 1);
  const status = await f.sessions.contextStatus("one");
  assert.equal(status.model.context_window, null);
  assert.equal(status.context_estimate.percent, null);
  assert.match(status.diary.notice!, /填写上限/);
});

test("a single completed large exchange can become a diary while current input remains verbatim", async t => {
  const f = await fixture(t, true, 20000);
  await f.seed(2, 5200);
  await f.sessions.chat("one", "这一条新问题绝不归档", () => {});
  await f.sessions.diaries.wait("one");
  assert.equal(f.calls.filter(c => c.max_tokens).length, 1);
  assert.equal((await f.engine.state("one")).diaries?.[0].source_ids.length, 2);
  const maintenance = JSON.stringify(f.calls.find(c => c.max_tokens).messages);
  assert.match(JSON.stringify(f.calls.find(c => !c.max_tokens).messages), /这一条新问题绝不归档/);
  await f.sessions.chat("one", "继续上个问题", () => {});
  const chat = JSON.stringify(f.calls.findLast(c => !c.max_tokens).messages);
  assert.doesNotMatch(maintenance, /这一条新问题绝不归档/);
  assert.match(chat, /这一条新问题绝不归档/);
  assert.doesNotMatch(chat, /原文编号0/);
});
