/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { Memory } from "../core/memory.ts";
import { MemoryEngine, MAX_DAILY_MEMORY_TOKENS, validateMemoryState, estimateTokens } from "../core/memory-engine.ts";
import { MemoryAdmin } from "../core/memory-admin.ts";
import { TOOL_TEXT_NOTICE } from "../core/tool-protocol-text.ts";
import { DIARY_MAX_CHARS, diaryContext, diaryRequestPlan, diarySourceRevision, writeDiary, type DiaryEntry } from "../core/memory-diary.ts";
import { collectTimes } from "../core/time.ts";
import { nextBatch } from "../core/memory-lifecycle.ts";
import { temporaryDirectory } from "./temporary-directory.ts";
import { reasoningLanguageMessages } from "../core/reasoning-language.ts";

async function fixture(t: TestContext, count = 6) {
  const root = await temporaryDirectory("whale-diary-engine-");
  const warnings: any[] = [];
  const logger: any = { info() {}, warn(...args: any[]) { warnings.push(args); }, error() {} };
  const memory = new Memory(join(root, "memory"), logger);
  t.after(async () => { await memory.queue; });
  await memory.init();
  const engine = new MemoryEngine(memory), requests: any[] = [];
  for (let index = 0; index < count; index++) await memory.appendEvent({ session: "one", type: "message",
    role: index % 2 ? "assistant" : "user", text: `原始记录${index}：` + "需要保留来源与事实的完整经历。".repeat(35),
    ts: `2020-01-0${index % 6 + 1}T08:00:00.000Z`, persona_revision: "revision-a",
    timezone: "Asia/Shanghai", channel: "plugin", account: "diary-fixture", origin: { plugin: "diary-fixture" },
    ...(index === 0 ? { occurred_at: "2019-12-31T08:00:00.000Z" } : {}) });
  const services: any = { memory, memoryEngine: engine, logger, llm: { chat: async (request: any) => {
    requests.push(request);
    return { text: JSON.stringify({ diary: "2020年1月，我与用户交流了这些经历。用户提供的事实仍以原始陈述为准，我的理解尚需后续验证。" }),
      toolCalls: [], finish_reason: "stop", usage: { prompt_tokens: 50, completion_tokens: 30 } };
  } } };
  const rows = await memory.readSession("one");
  const options = { services, id: "one", scope: "session", rows, provider: { model: "fixture-chat" },
    limit: 200000, outputTokens: 8192 };
  return { root, memory, engine, rows, services, requests, options, warnings };
}
function entry(rows: any[], patch: Partial<DiaryEntry> = {}): DiaryEntry {
  return { version: 1, id: randomUUID(), session: "one", scope: "session", text: "我记下了用户提供的经历，相关理解仍有待核实。",
    source_ids: rows.map(row => row.id), source_revision: diarySourceRevision(rows),
    created_at: "2026-11-08T08:00:00.000Z", ...collectTimes(undefined, rows), ...patch };
}

test("confirmed historical tool text is projected per reply and restored without rewriting its sources", async t => {
  const f = await fixture(t, 0);
  const admin = new MemoryAdmin(f.memory, { root: f.root, locks: new Set() }, f.services.logger);
  const block = '<｜DSML｜tool_calls><｜DSML｜invoke name="historic_marker"></｜DSML｜invoke></｜DSML｜tool_calls>';
  const text = ["正文 preservedstart", block, "结尾 preservedend"].join("\n");
  const subjectText = text + " subjectanchor", clean = subjectText.replace(block, TOOL_TEXT_NOTICE);
  const message = { type: "message", role: "assistant", session: "one", text, origin: { channel: "web", action: "生成回复" } };
  await f.memory.appendEvent({ ...message, id: "subject", text: subjectText });
  await f.memory.appendEvent({ ...message, id: "unconfirmed" });
  await f.memory.appendEvent({ ...message, id: "example", text: "\u0060\u0060\u0060xml\n" + block + "\n\u0060\u0060\u0060" });
  await f.memory.appendEvent({ ...message, id: "user", role: "user" });
  await f.memory.appendEvent({ ...message, id: "tool", type: "tool" });
  await f.memory.appendEvent({ ...message, id: "delivery", delivery_id: "out", origin: { action: "发送消息" } });
  await f.memory.appendEvent({ ...message, id: "imported", origin: undefined });
  await f.memory.appendEvent({ ...message, id: "current", tool_protocol_original: text });
  await f.memory.appendEvent({ ...message, id: "subject", session: "other", text: subjectText });
  const files = await f.memory.episodePaths("one"), originalFile = await readFile(files[0]);
  const original = await f.memory.readSession("one"), subject = original[0];
  const oldDiary = entry([subject]), unrelatedDiary = entry([original[1]]);
  await f.engine.commitDiary("one", oldDiary);
  await f.engine.commitDiary("one", unrelatedDiary);
  await f.engine.summaryState("one", "old", { text: "旧摘要", covered: 1 });
  await f.memory.writeSummary("old", "旧摘要", "one");
  const originalRevision = await f.engine.contextRevision("one");
  const review = await admin.session("one");
  assert.deepEqual(review.items, original);
  assert.deepEqual(review.tool_projections.map(p => p.record_id), ["subject", "unconfirmed"]);
  const preview = review.tool_projections[0];
  assert.equal(preview.enabled, false); assert.equal(preview.text, clean);
  assert.deepEqual(await f.engine.contextRows("one"), original);
  for (const id of ["example", "user", "tool", "delivery", "imported", "current"])
    await assert.rejects(f.engine.setToolProjection("one", id, preview.revision, true), /重新查看/);
  await assert.rejects(f.engine.setToolProjection("other", "subject", preview.revision, true), /重新查看/);
  await assert.rejects(f.engine.setToolProjection("one", "subject", "0".repeat(64), true), /重新查看/);
  await f.engine.setToolProjection("one", "subject", preview.revision, true);
  await f.engine.setToolProjection("one", "subject", preview.revision, true);
  const restarted = new MemoryEngine(f.memory), projected = await restarted.contextRows("one");
  await restarted.recoverSummaries();
  assert.equal(await f.memory.readSummary("old"), "旧摘要");
  assert.deepEqual(projected, [{ ...subject, text: clean }, ...original.slice(1)]);
  assert.deepEqual(await restarted.contextRows("one", projected), projected);
  assert.equal((await restarted.contextRows("other"))[0].text, subjectText);
  assert.equal((await admin.session("one")).tool_projections[0].enabled, true);
  assert.notEqual(await restarted.contextRevision("one"), originalRevision);
  const search = await restarted.search("one", "subjectanchor", { budget: 4000, persistTrace: false });
  assert.ok(search.items.some(row => row.id === "subject"));
  assert.doesNotMatch(JSON.stringify(search.items), /historic_marker/);
  assert.equal((await restarted.inspect("one")).items.find(row => row.id === "subject")?.text, clean);
  const diaries = await diaryContext(restarted, "one", "session", original);
  assert.deepEqual(diaries.entries.map(x => x.id), [unrelatedDiary.id]);
  assert.equal(diaries.remaining[0].text, clean);
  await assert.rejects(restarted.commitDiary("one", oldDiary), /来源已变更/);
  assert.equal(await restarted.readSummary("one", "old"), "");
  const checkpoint = await restarted.summaryState("one", "old");
  const projectedDiary = entry([projected[0]]);
  await restarted.commitDiary("one", projectedDiary);
  await restarted.commitSummary("one", "new", { text: "已确认版本摘要", covered: 1, input_revision: checkpoint.input_revision });
  await restarted.setToolProjection("one", "subject", preview.revision, false);
  assert.deepEqual(await restarted.contextRows("one"), original);
  assert.equal((await admin.session("one")).tool_projections[0].enabled, false);
  const restored = await diaryContext(restarted, "one", "session", original);
  assert.deepEqual(restored.entries.map(x => x.id), [oldDiary.id, unrelatedDiary.id]);
  assert.equal(restored.invalid, 1);
  assert.equal(await restarted.readSummary("one", "old"), "旧摘要");
  assert.equal(await restarted.readSummary("one", "new"), "");
  assert.deepEqual(await readFile(files[0]), originalFile);
  assert.equal(f.requests.length, 0);
  await writeFile(join(f.memory.sessionDir("one"), "knowledge", "state.json"), "{");
  const degraded = await admin.session("one");
  assert.deepEqual(degraded.items, original);
  assert.equal(degraded.tool_projections.length, 0);
  assert.match(degraded.warnings.join(" "), /仅显示档案原文/);
  assert.deepEqual((await admin.session("one", 2, 1)).warnings, []);
});

test("an existing confirmation on a mixed reply keeps its exact preview until the user restores it", async t => {
  const f = await fixture(t, 0);
  const admin = new MemoryAdmin(f.memory, { root: f.root, locks: new Set() }, f.services.logger);
  const invoke = '<｜DSML｜invoke name="example_tool"></｜DSML｜invoke>';
  const wrapped = "<｜DSML｜tool_calls>" + invoke + "</｜DSML｜tool_calls>";
  const raw = wrapped + "\n正文\n" + invoke;
  const oldText = TOOL_TEXT_NOTICE + "\n正文\n" + invoke;
  const newText = TOOL_TEXT_NOTICE + "\n正文\n" + TOOL_TEXT_NOTICE;
  const id = "mixed-reply", session = "one";
  await f.memory.appendEvent({ session, id, type: "message", role: "assistant", text: raw, origin: { action: "生成回复" } });
  const sampleId = "old-html-example", sample = "<pre>\n" + wrapped + "\n</pre>";
  await f.memory.appendEvent({ session, id: sampleId, type: "message", role: "assistant", text: sample, origin: { action: "生成回复" } });
  const oldRevision = createHash("sha256").update(JSON.stringify([session, id, raw, oldText])).digest("hex");
  const oldSampleText = "<pre>\n" + TOOL_TEXT_NOTICE + "\n</pre>";
  const sampleRevision = createHash("sha256").update(JSON.stringify([session, sampleId, sample, oldSampleText])).digest("hex");
  const latest = (await admin.session(session)).tool_projections[0];
  assert.equal(latest.text, newText);
  await f.engine.setToolProjection(session, id, latest.revision, true);
  const state = await f.engine.state(session);
  state.records.find(record => record.id === id).tool_protocol_projection = oldRevision;
  state.records.push({ id: sampleId, kind: "event-state", status: "active", pinned: false, tool_protocol_projection: sampleRevision });
  await writeFile(join(f.memory.sessionDir(session), "knowledge", "state.json"), JSON.stringify(state));

  assert.equal((await f.engine.contextRows(session))[0].text, oldText);
  assert.deepEqual((await admin.session(session)).tool_projections[0], {
    record_id: id, enabled: true, revision: oldRevision, text: oldText,
  });
  await f.engine.setToolProjection(session, id, oldRevision, false);
  assert.equal((await f.engine.contextRows(session))[0].text, raw);
  assert.equal((await admin.session(session)).tool_projections[0].revision, latest.revision);
  await assert.rejects(f.engine.setToolProjection(session, id, oldRevision, true), /重新查看/);
  await f.engine.setToolProjection(session, id, latest.revision, true);
  assert.equal((await f.engine.contextRows(session))[0].text, newText);
  assert.equal((await f.memory.readSession(session))[0].text, raw);
  // The newer recognizer protects HTML samples, but the previously approved view can still be undone.
  const review = (await admin.session(session)).tool_projections.find(p => p.record_id === sampleId);
  assert.equal(review?.revision, sampleRevision);
  assert.equal(review?.enabled, true);
  await f.engine.setToolProjection(session, sampleId, sampleRevision, false);
  assert.equal((await f.engine.contextRows(session))[1].text, sample);
  assert.ok(!(await admin.session(session)).tool_projections.some(p => p.record_id === sampleId));
});

test("restarting preserves Markdown only across manual projections and clears it after plugin input exclusions", async t => {
  const f = await fixture(t, 4), id = "one";
  const text = '<｜DSML｜calls><｜DSML｜invoke name="old_tool"></｜DSML｜invoke></｜DSML｜calls>';
  await f.memory.appendEvent({ session: id, id: "old_reply", type: "message", role: "assistant", text,
    origin: { channel: "web", action: "生成回复" } });
  const admin = new MemoryAdmin(f.memory, { root: f.root, locks: new Set() }, f.services.logger);
  const review = (await admin.session(id)).tool_projections[0];
  const project = (enabled: boolean) => f.engine.setToolProjection(id, review.record_id, review.revision, enabled);
  const recover = () => new MemoryEngine(f.memory).recoverSummaries();
  const save = async (key: string) => {
    const checkpoint = await f.engine.summaryState(id, key);
    await f.engine.commitSummary(id, key, { input_revision: checkpoint.input_revision, text: key, covered: 1 });
    await f.memory.writeSummary(key, key, id);
  };
  const plugin = f.engine.plugin("diary-fixture", () => {});
  await save("original");
  await plugin.excludeInputs(id, [f.rows[0].id]);
  await recover();
  assert.equal(await f.memory.readSummary("original"), "", "previous plugin-only privacy behavior");
  await save("after_first_exclusion");
  await project(true);
  await recover();
  assert.equal(await f.memory.readSummary("after_first_exclusion"), "after_first_exclusion");
  assert.equal(await f.engine.readSummary(id, "after_first_exclusion"), "");
  await save("while_projected");
  await project(false);
  await recover();
  assert.equal(await f.memory.readSummary("while_projected"), "while_projected", "undo only changed the human projection");
  assert.equal(await f.engine.readSummary(id, "while_projected"), "");
  await project(true);
  await plugin.excludeInputs(id, [f.rows[2].id]);
  await recover();
  assert.equal(await f.memory.readSummary("after_first_exclusion"), "");
  assert.equal(await f.memory.readSummary("while_projected"), "", "a new privacy exclusion clears projected material too");
});

test("diary preflight exactly matches generation messages and reservation without mutating state or sources", async t => {
  const f = await fixture(t), rows = structuredClone(f.rows), state = await f.engine.state("one");
  const input = { rows: f.rows, scope: "session", timezone: "Asia/Shanghai", outputTokens: 8192 };
  const planned = diaryRequestPlan(input);
  assert.deepEqual(diaryRequestPlan(input), planned);
  assert.deepEqual(f.rows, rows); assert.deepEqual(await f.engine.state("one"), state);
  assert.equal(f.requests.length, 0);
  let reserved = 0;
  const reserve = f.engine.reserveMemoryRequest.bind(f.engine);
  f.engine.reserveMemoryRequest = async (id, amount) => { reserved = amount; return reserve(id, amount); };
  assert.equal((await writeDiary({ ...f.options, timezone: "Asia/Shanghai" })).status, "written");
  const actualMessages = f.requests[0].messages;
  assert.deepEqual(actualMessages, planned.messages);
  assert.equal(reserved, planned.reserved);
  assert.equal(JSON.parse(actualMessages[1].content).written_at, undefined);
});

test("diaries append original source ranges atomically, survive restart, and do not write cognitions", async t => {
  const f = await fixture(t), original = await f.memory.readSession("one");
  const first = await writeDiary({ ...f.options, rows: f.rows.slice(0, 3) });
  assert.equal(first.status, "written"); assert.ok(first.entry);
  const second = await writeDiary({ ...f.options, rows: f.rows.slice(3) });
  assert.equal(second.status, "written");
  const restarted = new MemoryEngine(f.memory), state = await restarted.state("one");
  const context = await diaryContext(restarted, "one", "session", f.rows);
  assert.equal(context.entries.length, 2); assert.equal(context.remaining.length, 0); assert.equal(context.invalid, 0);
  assert.equal(state.records.length, 0); assert.deepEqual(state.summaries, {});
  assert.equal(state.usage.memory.requests, 2); assert.equal(state.daily.reserved, 160);
  assert.deepEqual(await f.memory.readSession("one"), original);
  const request = JSON.parse(f.requests[1].messages[1].content);
  assert.deepEqual(request.records.map((row: any) => row.id), f.rows.slice(3).map(row => row.id));
  assert.equal(request.previous, undefined); assert.doesNotMatch(JSON.stringify(request), /2020年1月，我与用户交流/);
  assert.match(f.requests[0].messages[0].content, /第一人称/);
  assert.match(f.requests[0].messages[0].content, /我的推测/);
  assert.match(f.requests[0].messages[0].content, /日记写作日期当作事件日期/);
  const record = JSON.parse(f.requests[0].messages[1].content).records[0];
  assert.equal(record.message_time, "2020-01-01 16:00 UTC+8");
  assert.equal(record.occurred_at, "2019-12-31 16:00 UTC+8");
  assert.equal(record.ts, undefined);
  assert.equal(f.rows[0].occurred_at, "2019-12-31T08:00:00.000Z");
  assert.match(first.entry.created_at, /^2026-/); assert.match(first.entry.time_range.start!, /^2020-/);
});

test("diary paragraph dates come from the cited local message, not the event, creation date or batch position", async t => {
  const f = await fixture(t, 0);
  for (const [index, ts] of ["2026-10-01T05:48:55Z", "2026-10-13T17:18:59Z", "2026-10-17T20:10:50Z",
    "2026-10-25T20:05:38Z", "2026-10-26T02:00:00Z", undefined].entries()) {
    await f.memory.appendEvent({ session: "one", type: "message", role: index % 2 ? "assistant" : "user",
      text: "只保留有依据的时间。".repeat(45), ts,
      ...(index === 1 ? { occurred_at: "2026-10-04T11:00:00Z" } : {}),
      ...(index === 4 ? { timezone: "America/New_York" } : {}) });
  }
  const rows = await f.memory.readSession("one");
  const original = structuredClone(rows);
  const texts = ["用户介绍了姐姐", "约定日期为十二月二十四日", "礼物暂放在西屋", "用户定了刊名", "按原时区", "时间缺失"];
  f.services.llm.chat = async (request: any) => {
    const data = JSON.parse(request.messages[1].content);
    assert.deepEqual(data.records.map((r: any) => r.ref), [0, 1, 2, 3, 4, 5]);
    return { text: JSON.stringify({ diary: texts.map((text, ref) => ({ ref, text })).reverse() }), toolCalls: [],
      finish_reason: "stop", usage: { prompt_tokens: 780, completion_tokens: 150 } };
  };
  const result = await writeDiary({ ...f.options, rows, timezone: "Asia/Shanghai" });
  assert.equal(result.status, "written");
  assert.equal(result.entry!.text, ["2026-10-01", "2026-10-14", "2026-10-18", "2026-10-26", "2026-10-25", ""]
    .map((d, i) => (d ? "【记录于 " + d + "】" : "【记录时间不详】") + texts[i]).join("\n\n"));
  assert.deepEqual(await f.memory.readSession("one"), original);
  assert.deepEqual(result.entry!.time_range, collectTimes(undefined, original).time_range);
  assert.equal((await diaryContext(f.engine, "one", "session", rows)).entries[0].text, result.entry!.text);
});

for (const ref of [-1, 1.2, 2, "1", null]) test("invalid diary paragraph reference preserves coverage and never retries: " + ref, async t => {
  const f = await fixture(t, 2);
  let calls = 0;
  f.services.llm.chat = async () => {
    calls++;
    return { text: JSON.stringify({ diary: [{ ref: 0, text: "已知日期" }, { ref, text: "错误来源" }] }),
      toolCalls: [], finish_reason: "stop", usage: { prompt_tokens: 700, completion_tokens: 20 } };
  };
  const result = await writeDiary({ ...f.options, retryOnLength: true });
  assert.equal(result.status, "failed");
  assert.match(result.reason!, /原文编号/);
  assert.equal(calls, 1);
  const context = await diaryContext(f.engine, "one", "session", f.rows);
  assert.equal(context.entries.length, 0);
  assert.deepEqual(context.remaining, f.rows);
  assert.equal((await f.engine.state("one")).daily.reserved, 720);
});

test("a single diary accepts more than twenty whole messages and more than two hundred characters", async t => {
  const f = await fixture(t, 31);
  await f.engine.settings("one", { ...(await f.engine.state("one")).settings, daily_memory_tokens: 200000 }, []);
  const prose = "我记得用户逐步解释了事情的经过；明确陈述与我的推测分别保留。".repeat(14);
  f.services.llm.chat = async (request: any) => {
    f.requests.push(request);
    return { text: JSON.stringify({ diary: prose, cognition: [1, 2, 3, 4] }), usage: { prompt_tokens: 500, completion_tokens: 500 } };
  };
  const result = await writeDiary(f.options);
  assert.equal(result.status, "written"); assert.equal(result.entry?.text, prose);
  assert.equal(JSON.parse(f.requests[0].messages[1].content).records.length, 31);
  assert.equal(JSON.parse(f.requests[0].messages[1].content).records[0].text, f.rows[0].text);
  assert.equal((await f.engine.state("one")).records.length, 0);
});

test("filtering or editing invalidates only the diary that covers that source", async t => {
  const f = await fixture(t), a = entry(f.rows.slice(0, 2)), b = entry(f.rows.slice(2, 4));
  await f.engine.commitDiary("one", a); await f.engine.commitDiary("one", b);
  const filtered = await diaryContext(f.engine, "one", "session", f.rows.slice(1));
  assert.equal(filtered.invalid, 1); assert.deepEqual(filtered.entries.map(x => x.id), [b.id]);
  assert.ok(filtered.remaining.some(row => row.id === f.rows[1].id));
  const edited = structuredClone(f.rows); edited[0].text += "新更正";
  const changed = await diaryContext(f.engine, "one", "session", edited);
  assert.equal(changed.invalid, 1); assert.deepEqual(changed.entries.map(x => x.id), [b.id]);
  const plugin = f.engine.plugin("diary-fixture", () => {});
  await plugin.excludeInputs("one", [f.rows[0].id]);
  const excluded = await diaryContext(f.engine, "one", "session", f.rows);
  assert.equal(excluded.invalid, 1); assert.deepEqual(excluded.entries.map(x => x.id), [b.id]);
  assert.ok(!excluded.remaining.some(row => row.id === f.rows[0].id));
  assert.equal((await f.engine.state("one")).diaries.length, 2, "invalid prose remains in the audit archive");
  assert.deepEqual(await f.memory.readSession("one"), f.rows);
});

test("commit rechecks current persisted source, enforces scope, overlap and immutable IDs", async t => {
  const f = await fixture(t), a = entry(f.rows.slice(0, 2));
  await f.engine.commitDiary("one", a); await f.engine.commitDiary("one", structuredClone(a));
  assert.equal((await f.engine.state("one")).diaries.length, 1);
  await assert.rejects(f.engine.commitDiary("one", { ...a, text: "不能覆盖" }), /不能覆盖/);
  await assert.rejects(f.engine.commitDiary("one", entry(f.rows.slice(1, 3))), /重叠/);
  await assert.rejects(f.engine.commitDiary("other", a), /不属于/);
  await assert.rejects(f.engine.commitDiary("one", entry(f.rows.slice(2), { scope: "persona:revision-b" })), /来源已变更/);
  await assert.rejects(f.engine.commitDiary("one", entry([...f.rows.slice(2)].reverse())), /来源已变更/);
  const second = entry(f.rows.slice(2, 4)), stale = entry(f.rows.slice(4));
  const results = await Promise.allSettled([f.engine.commitDiary("one", second), f.engine.commitDiary("one", entry(f.rows.slice(2, 4)))]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  const files = await f.memory.episodePaths("one");
  const edited = structuredClone(f.rows); edited[4].text += "原文已编辑";
  await writeFile(files[0], edited.map(row => JSON.stringify(row)).join("\n") + "\n");
  await assert.rejects(f.engine.commitDiary("one", stale), /来源已变更/);
  assert.equal((await f.engine.state("one")).diaries.length, 2);
  await f.engine.commitDiary("one", entry(edited.slice(4)));
  assert.equal((await f.engine.state("one")).diaries.length, 3);
});

test("semantic scopes and sessions reuse only their own diary entries", async t => {
  const f = await fixture(t), scoped = entry(f.rows.slice(0, 2), { scope: "persona:revision-a" });
  await f.engine.commitDiary("one", scoped);
  assert.equal((await diaryContext(f.engine, "one", "session", f.rows)).entries.length, 0);
  assert.equal((await diaryContext(f.engine, "one", "persona:revision-b", f.rows)).entries.length, 0);
  assert.equal((await diaryContext(f.engine, "one", "persona:revision-a", f.rows)).entries.length, 1);
  assert.equal((await diaryContext(f.engine, "other", "persona:revision-a", f.rows)).entries.length, 0);
  await f.engine.commitDiary("one", entry(f.rows.slice(0, 2)));
  assert.equal((await f.engine.state("one")).diaries.length, 2, "separate explicit history scopes own independent projections");
});

test("summarization distinguishes same-name speakers and preserves legacy sender IDs without attributing assistant or tool work to them", async t => {
  const f = await fixture(t, 0);
  const common = { session: "one", type: "message", channel: "letters", account: "mailbox", peer: "room",
    origin: { plugin: "letters", channel: "letters", platform: "Mailbox" }, ts: "2020-01-03T08:00:00.000Z" };
  for (const message of [
    { role: "user", sender: "friend-a", senderProfile: { nickname: "同名", remark: "甲" }, text: "我想读诗。".repeat(40) },
    { role: "user", sender: "friend-b", senderProfile: { nickname: "同名", remark: "乙" }, text: "我想画画。".repeat(40) },
    { role: "user", sender: "legacy-id", text: "我的旧消息。" },
    { role: "assistant", sender: "trigger-only", senderProfile: { remark: "触发者" }, persona_name: "鲸鲸", text: "我的回答。" },
    { role: "tool", sender: "trigger-only", senderProfile: { remark: "触发者" }, text: "已完成查询。" },
  ]) await f.memory.appendEvent({ ...common, ...message });
  const rows = await f.memory.readSession("one");
  const result = await writeDiary({ ...f.options, rows });
  assert.equal(result.status, "written", result.reason);
  const [instruction, material] = f.requests[0].messages;
  assert.match(instruction.content, /同名/);
  const records = JSON.parse(material.content).records;
  assert.equal(records[3].persona_name, "鲸鲸");
  const expected = [
    { sender: "friend-a", account: "mailbox", peer: "room", nickname: "同名", remark: "甲" },
    { sender: "friend-b", account: "mailbox", peer: "room", nickname: "同名", remark: "乙" },
    { sender: "legacy-id", account: "mailbox", peer: "room" }, undefined, undefined,
  ];
  for (const projected of [records, nextBatch(rows, {})!.batch]) {
    assert.deepEqual(projected.map((row: any) => row.speaker), expected);
    assert.doesNotMatch(JSON.stringify(projected), /trigger-only|触发者/);
    assert.deepEqual(projected.map((row: any) => row.text), rows.map(row => row.text));
  }
  assert.deepEqual(await f.memory.readSession("one"), rows);
});

test("imported tool messages retain role and fingerprint while independent tool work records stay outside diaries", async t => {
  const f = await fixture(t, 2);
  await f.memory.appendEvent({ session: "one", type: "message", role: "tool", text: "已核实的历史工具结果。".repeat(80),
    ts: "2020-01-03T08:00:00.000Z", persona_revision: "revision-a", origin: { action: "历史工具返回" } });
  await f.memory.appendEvent({ session: "one", type: "tool", role: "tool", name: "archive-only",
    text: "WORK_ARCHIVE_MUST_NOT_BECOME_DIARY", result: { internal: "WORK_PRIVATE_RESULT" },
    ts: "2020-01-04T08:00:00.000Z" });
  const all = await f.memory.readSession("one"), messages = all.filter(row => row.type === "message");
  const result = await writeDiary({ ...f.options, rows: messages });
  assert.equal(result.status, "written");
  assert.deepEqual(result.entry?.source_ids, messages.map(row => row.id));
  assert.equal(result.entry?.source_revision, diarySourceRevision(messages));
  const request = JSON.parse(f.requests[0].messages[1].content);
  assert.equal(request.records.at(-1).role, "tool");
  assert.equal(request.records.at(-1).text, messages.at(-1).text);
  assert.doesNotMatch(JSON.stringify(f.requests), /WORK_ARCHIVE_MUST_NOT_BECOME_DIARY|WORK_PRIVATE_RESULT/);
  assert.match(f.requests[0].messages[0].content, /不把发起调用当作成功/);
  assert.equal((await diaryContext(f.engine, "one", "session", messages)).entries.length, 1);
  const edited = structuredClone(messages); edited.at(-1).text += "工具结果已更正";
  assert.equal((await diaryContext(f.engine, "one", "session", edited)).invalid, 1);
  await assert.rejects(f.engine.commitDiary("one", entry(all.slice(-1))), /来源已变更/);
  assert.deepEqual(await f.memory.readSession("one"), all);
});

test("bad output pauses persistently, preserves earlier diary and original rows, and requires explicit retry", async t => {
  const f = await fixture(t), preserved = entry(f.rows.slice(0, 2));
  await f.engine.commitDiary("one", preserved);
  f.services.llm.chat = async (request: any) => { f.requests.push(request); return {
    text: '{"diary":"PRIVATE_MODEL_OUTPUT', finish_reason: "stop", usage: { prompt_tokens: 70, completion_tokens: 15 } };
  };
  const options = { ...f.options, rows: f.rows.slice(2) };
  const failed = await writeDiary(options);
  assert.equal(failed.status, "failed");
  const state = await f.engine.state("one");
  assert.equal(state.usage.memory.requests, 1); assert.equal(state.daily.reserved, 85);
  assert.equal(state.diaries.length, 1); assert.deepEqual(await f.memory.readSession("one"), f.rows);
  assert.doesNotMatch(JSON.stringify(f.warnings), /PRIVATE_MODEL_OUTPUT/);
  const restarted = new MemoryEngine(f.memory); f.services.memoryEngine = restarted;
  assert.equal((await writeDiary(options)).status, "paused"); assert.equal(f.requests.length, 1);
  assert.ok((await diaryContext(restarted, "one", "session", f.rows)).paused);
  await restarted.retryDiary("one", "persona:revision-a");
  assert.equal((await writeDiary(options)).status, "paused", "reset does not cross scopes");
  await restarted.retryDiary("one", "session");
  f.services.llm.chat = async (request: any) => { f.requests.push(request); return { text: '{"diary":"我与用户继续交流，保留来源及不确定性。"}',
    usage: { prompt_tokens: 20, completion_tokens: 10 } }; };
  assert.equal((await writeDiary(options)).status, "written"); assert.equal(f.requests.length, 2);
  assert.equal((await restarted.state("one")).diaries[0].text, preserved.text);
});

test("truncated, empty, abnormal and non-saving responses do not advance source coverage", async t => {
  for (const output of [
    { text: '{"diary":"完整JSON也不能接受截断。"}', finish_reason: "length" },
    { text: '{"diary":""}' }, { text: '{"diary":"未正常结束。"}', finish_reason: "content_filter" },
    { text: JSON.stringify({ diary: "原".repeat(3000) }) },
  ]) await t.test(JSON.stringify(output).slice(0, 80), async child => {
    const f = await fixture(child, 2);
    f.services.llm.chat = async () => ({ ...output, usage: { prompt_tokens: 10, completion_tokens: 20 } });
    const result = await writeDiary(f.options);
    assert.equal(result.status, "failed");
    const context = await diaryContext(f.engine, "one", "session", f.rows);
    assert.equal(context.entries.length, 0); assert.equal(context.remaining.length, 2); assert.ok(context.paused);
    assert.equal((await f.engine.state("one")).daily.reserved, 30);
  });
});

const truncated = { text: '{"diary":"PARTIAL_PRIVATE_OUTPUT', finish_reason: "length",
  usage: { prompt_tokens: 3000, completion_tokens: 1000 } };

test("a length retry settles each request once, keeps the output ceiling and commits only complete earlier exchanges", async t => {
  const f = await fixture(t, 8);
  const original = structuredClone(f.rows), reserved: number[] = [];
  const reserve = f.engine.reserveMemoryRequest.bind(f.engine);
  f.engine.reserveMemoryRequest = async (id, tokens) => {
    reserved.push(tokens);
    return reserve(id, tokens);
  };
  const success = f.services.llm.chat;
  f.services.llm.chat = async (req: any) => {
    if (f.requests.length) return success(req);
    f.requests.push(req);
    return truncated;
  };
  const result = await writeDiary({ ...f.options, retryOnLength: true, provider: {
    model: "deepseek-flash", reasoning_language: "zh", parameters: { max_completion_tokens: 12000 } } });
  assert.equal(result.status, "written");
  assert.equal(result.retried, true);
  assert.equal(f.requests.length, 2);
  for (const [i, req] of f.requests.entries()) {
    assert.equal(req.max_tokens, undefined);
    assert.equal(req.provider.parameters.max_completion_tokens, 8192);
    assert.equal(req.provider.parameters.thinking.type, "disabled");
    assert.equal(reserved[i], estimateTokens(JSON.stringify(reasoningLanguageMessages(req.messages, "zh"))) + 8192);
    assert.doesNotMatch(JSON.stringify(req), /PARTIAL_PRIVATE_OUTPUT/);
  }
  const ids = result.entry!.source_ids;
  assert.ok(ids.length > 0 && ids.length < original.length && ids.length % 2 === 0);
  assert.deepEqual(ids, original.slice(0, ids.length).map(row => row.id));
  const state = await f.engine.state("one");
  assert.equal(state.daily.reserved, 4080);
  assert.equal(state.usage.memory.requests, 2);
  assert.equal(state.diaries.length, 1);
  assert.deepEqual(state.diary_failures, {});
  assert.deepEqual((await diaryContext(f.engine, "one", "session", original)).remaining, original.slice(ids.length));
  assert.deepEqual(await f.memory.readSession("one"), original);
  assert.doesNotMatch(JSON.stringify(state), /PARTIAL_PRIVATE_OUTPUT/);
});

for (const scenario of ["disabled", "indivisible", "twice", "budget", "unknown usage", "bad JSON",
  "network", "cancelled", "source changed", "overflow", "settlement failure", "reservation race"] as const)
  test("diary retry guard: " + scenario, async t => {
    const f = await fixture(t, scenario === "indivisible" ? 2 : 6);
    if (scenario === "budget" || scenario === "unknown usage")
      await f.engine.updateMemoryBudget("one", { daily_memory_tokens: 20000 });
    const controller = new AbortController();
    const opts = { ...f.options, retryOnLength: scenario !== "disabled", signal: controller.signal,
      canFreeSpace: (count: number) => scenario !== "overflow" || count === f.rows.length };
    if (scenario === "reservation race") {
      const reserve = f.engine.reserveMemoryRequest.bind(f.engine);
      f.engine.reserveMemoryRequest = (id, n) => f.requests.length ? Promise.resolve(null) : reserve(id, n);
    }
    const settle = f.engine.settleMemoryRequest.bind(f.engine);
    f.engine.settleMemoryRequest = async (...args) => {
      await settle(...args);
      if (scenario === "cancelled") controller.abort();
      if (scenario === "source changed") await f.engine.plugin("diary-fixture", () => {}).excludeInputs("one", [f.rows[0].id]);
      if (scenario === "settlement failure") throw Error("simulated settlement failure");
    };
    f.services.llm.chat = async (req: any) => {
      f.requests.push(req);
      if (scenario === "budget") return { ...truncated, usage: { prompt_tokens: 11000, completion_tokens: 8000 } };
      if (scenario === "network") throw Error("simulated failure");
      if (scenario === "unknown usage") return { ...truncated, usage: undefined };
      if (scenario === "bad JSON") return { ...truncated, finish_reason: "stop" };
      if (scenario === "settlement failure") return { text: '{"diary":"本次经历。"}', finish_reason: "stop", usage: truncated.usage };
      return truncated;
    };
    const result = await writeDiary(opts);
    assert.equal(result.status, "failed");
    const count = scenario === "twice" ? 2 : 1;
    const state = await f.engine.state("one");
    assert.equal(f.requests.length, count);
    assert.equal(state.usage.memory.requests, count);
    assert.equal(state.diaries.length, 0);
    assert.deepEqual(await f.memory.readSession("one"), f.rows);
    if (scenario === "budget") assert.equal(state.daily.reserved, 19000);
    if (scenario === "twice") assert.equal(state.daily.reserved, 8000);
    if (scenario === "unknown usage" || scenario === "network") {
      assert.equal(state.usage.memory.unknown_requests, 1);
      assert.ok(state.daily.reserved > 8192);
    }
    if (scenario === "cancelled") assert.deepEqual(state.diary_failures, {});
    else {
      assert.ok(state.diary_failures.session);
      assert.equal((await writeDiary(opts)).status, "paused");
      assert.equal(f.requests.length, count);
    }
  });

test("cancellation before send refunds reservation and creates neither request usage nor pause", async t => {
  const f = await fixture(t), controller = new AbortController(), reserve = f.engine.reserveMemoryRequest.bind(f.engine);
  f.engine.reserveMemoryRequest = async (...args) => { const ticket = await reserve(...args); controller.abort(); return ticket; };
  const result = await writeDiary({ ...f.options, signal: controller.signal });
  assert.equal(result.status, "failed"); assert.equal(f.requests.length, 0);
  const state = await f.engine.state("one");
  assert.equal(state.daily.reserved, 0); assert.equal(state.usage.memory.requests, 0); assert.deepEqual(state.diary_failures, {});
});

test("cancellation after response charges observed usage without saving or pausing", async t => {
  const f = await fixture(t), controller = new AbortController();
  f.services.llm.chat = async () => { controller.abort(); return { text: '{"diary":"我记下了经历。"}',
    usage: { prompt_tokens: 10, completion_tokens: 20 } }; };
  assert.equal((await writeDiary({ ...f.options, signal: controller.signal })).status, "failed");
  const state = await f.engine.state("one");
  assert.equal(state.daily.reserved, 30); assert.equal(state.usage.memory.requests, 1);
  assert.equal(state.diaries.length, 0); assert.deepEqual(state.diary_failures, {});
});

test("failed transport records one unknown request and retains conservative reservation", async t => {
  const f = await fixture(t);
  f.services.llm.chat = async () => { throw Error("PRIVATE_TRANSPORT_DETAILS"); };
  assert.equal((await writeDiary(f.options)).status, "failed");
  const state = await f.engine.state("one");
  assert.equal(state.usage.memory.requests, 1); assert.equal(state.usage.memory.unknown_requests, 1);
  assert.ok(state.daily.reserved > f.options.outputTokens); assert.ok(state.diary_failures.session);
  assert.doesNotMatch(JSON.stringify(f.warnings), /PRIVATE_TRANSPORT_DETAILS/);
});

test("source exclusion during generation rejects the entire commit and preserves the old diary", async t => {
  const f = await fixture(t), existing = entry(f.rows.slice(0, 2));
  await f.engine.commitDiary("one", existing);
  const plugin = f.engine.plugin("diary-fixture", () => {});
  f.services.llm.chat = async () => {
    await plugin.excludeInputs("one", [f.rows[2].id]);
    return { text: '{"diary":"我曾与用户交流这些经历。"}', usage: { prompt_tokens: 100, completion_tokens: 30 } };
  };
  assert.equal((await writeDiary({ ...f.options, rows: f.rows.slice(2) })).status, "failed");
  const state = await f.engine.state("one");
  assert.deepEqual(state.diaries, [existing]); assert.equal(state.daily.reserved, 130);
  const context = await diaryContext(f.engine, "one", "session", f.rows);
  assert.deepEqual(context.entries, [existing]); assert.equal(context.remaining.length, 3);
  assert.ok(context.paused);
});

test("completed output uses provider usage, not an approximate local output-token veto", async t => {
  const f = await fixture(t, 6), prose = "我记得用户的说明，我的理解仍有不确定之处。".repeat(15);
  f.services.llm.chat = async () => ({ text: JSON.stringify({ diary: prose }), finish_reason: "stop",
    usage: { prompt_tokens: 100, completion_tokens: 250 } });
  const result = await writeDiary({ ...f.options, outputTokens: 256 });
  assert.equal(result.status, "written"); assert.equal(result.entry?.text, prose);
  assert.equal((await f.engine.state("one")).daily.reserved, 350);
});

test("diary output reservation overrides max_completion_tokens without sending conflicting limits", async t => {
  const f = await fixture(t), provider = { model: "fixture-chat", parameters: { max_completion_tokens: 16000, max_tokens: 2000 } };
  f.services.llm.chat = async (request: any) => {
    f.requests.push(request);
    assert.equal(request.max_tokens, undefined);
    assert.equal(request.provider.parameters.max_tokens, undefined);
    assert.equal(request.provider.parameters.max_completion_tokens, 512);
    return { text: '{"diary":"我记下了用户的经历，尚未确定的理解仍待核实。"}', finish_reason: "stop",
      usage: { prompt_tokens: 50, completion_tokens: 30 } };
  };
  assert.equal((await writeDiary({ ...f.options, provider, outputTokens: 512 })).status, "written");
  assert.equal((await f.engine.state("one")).daily.reserved, 80);
  assert.deepEqual(provider.parameters, { max_completion_tokens: 16000, max_tokens: 2000 });
});

test("cancellation while waiting to commit is checked inside the atomic write queue", async t => {
  const f = await fixture(t), controller = new AbortController(), commit = f.engine.commitDiary.bind(f.engine);
  f.engine.commitDiary = async (...args) => {
    controller.abort();
    return commit(...args);
  };
  assert.equal((await writeDiary({ ...f.options, signal: controller.signal })).status, "failed");
  const state = await f.engine.state("one");
  assert.equal(state.diaries.length, 0); assert.deepEqual(state.diary_failures, {});
  assert.equal(state.daily.reserved, 80); assert.equal(state.usage.memory.requests, 1);
});

test("insufficient budget and capacity do not send requests or auto-pause", async t => {
  const f = await fixture(t);
  assert.equal((await writeDiary({ ...f.options, limit: 100 })).status, "capacity");
  await f.engine.settings("one", { ...(await f.engine.state("one")).settings, daily_memory_tokens: 0 }, []);
  assert.equal((await writeDiary(f.options)).status, "budget");
  assert.equal(f.requests.length, 0);
  const state = await f.engine.state("one");
  assert.equal(state.usage.memory.requests, 0); assert.deepEqual(state.diary_failures, {}); assert.equal(state.daily.reserved, 0);
});

test("a large diary can reserve from the default guard and never exceed the remaining balance", async t => {
  const f = await fixture(t);
  assert.equal((await f.engine.state("one")).settings.daily_memory_tokens, 500000);
  const initial = await f.engine.reserveMemoryRequest("one", 300000);
  assert.ok(initial);
  assert.equal(await f.engine.reserveMemoryRequest("one", 200001), null);
  await f.engine.settleMemoryRequest("one", initial, undefined, { notSent: true });
  const settings = { ...(await f.engine.state("one")).settings, daily_memory_tokens: MAX_DAILY_MEMORY_TOKENS };
  await f.engine.settings("one", settings, []);
  const restarted = new MemoryEngine(f.memory);
  assert.equal((await restarted.state("one")).settings.daily_memory_tokens, 10000000);
  const ticket = await restarted.reserveMemoryRequest("one", 300000);
  assert.ok(ticket);
  await restarted.settleMemoryRequest("one", ticket, { prompt_tokens: 280000, completion_tokens: 8000 });
  assert.equal((await restarted.state("one")).daily.reserved, 288000);
  for (const daily of [MAX_DAILY_MEMORY_TOKENS + 1, -1, 1.5, Infinity]) {
    await assert.rejects(restarted.settings("one", { ...settings, daily_memory_tokens: daily }, []), /每日整理预算/);
    const corrupt = structuredClone(await restarted.state("one"));
    corrupt.settings.daily_memory_tokens = daily;
    assert.throws(() => validateMemoryState(corrupt), /整理预算损坏/);
  }
  assert.equal((await restarted.state("one")).settings.daily_memory_tokens, MAX_DAILY_MEMORY_TOKENS);
});

test("optional diary state preserves old fixtures and validates new fields at restore boundaries", async t => {
  const f = await fixture(t), legacy: any = await f.engine.state("one");
  delete legacy.diaries; delete legacy.diary_failures;
  assert.doesNotThrow(() => validateMemoryState(legacy));
  const file = join(f.memory.root, "sessions", "one", "knowledge", "state.json");
  await f.engine.pauseDiary("one", "session", "测试暂停");
  await writeFile(file, JSON.stringify(legacy));
  assert.equal((await diaryContext(new MemoryEngine(f.memory), "one", "session", f.rows)).entries.length, 0);
  const fresh = entry(f.rows);
  await f.engine.commitDiary("one", fresh);
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.equal(saved.diaries.length, 1); assert.equal(saved.summaries && Object.keys(saved.summaries).length, 0);
  for (const patch of [{ source_ids: [] }, { source_ids: ["bad:id"] }, { source_revision: "bad" },
    { session: "../escape" }, { scope: "unknown" }, { created_at: "yesterday" }, { text: "字".repeat(DIARY_MAX_CHARS + 1) }]) {
    const broken = structuredClone(saved); Object.assign(broken.diaries[0], patch);
    assert.throws(() => validateMemoryState(broken));
  }
});
