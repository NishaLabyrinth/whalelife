/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Memory } from "../core/memory.ts";
import { MemoryEngine } from "../core/memory-engine.ts";
import { matchingHistory, memoryWindow, contextPolicy } from "../core/session-context.ts";
import { historyEntry, diaryPrefix, fittingDiaryPrefix } from "../core/context-material.ts";
import { diaryContext, diaryRequestPlan, writeDiary } from "../core/memory-diary.ts";
import { diaryRowInScope } from "../core/memory-diary-state.ts";
import { renderHistory } from "../core/provenance.ts";
import { timeContext } from "../core/time.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const message = (id: string, revision: string, role = "user") => ({ id, type: "message", role,
  session: "one", text: id, persona_revision: revision, ts: "2026-12-01T08:00:00.000Z" });
const background = (index = 0, revision = "revision-a", group = "group-a", count = 3) => ({
  type: "plugin_context", role: "background", id: `${group}_${index}`, session: "one",
  group_id: group, part_index: index, part_count: count, owner: "fixture-plugin", key: group,
  author: "persona", persona_id: revision, persona_name: "原文作者", persona_revision: revision,
  origin: { plugin: "fixture-plugin", platform: "fixture", action: "保存经历" },
  ts: "2026-12-02T08:00:00.000Z", occurred_at: "2026-12-01T07:00:00.000Z",
  text: `分片${index}原文：` + "我记住这次经历中的感受，但还不确定下一次会有什么不同。".repeat(30),
});
const ids = (rows: any[]) => rows.map(row => row.id);

async function fixture(t: TestContext) {
  const root = await temporaryDirectory("whale-background-context-");
  const logger: any = { info() {}, warn() {}, error() {} };
  const memory = new Memory(join(root, "memory"), logger);
  t.after(async () => { await memory.queue; });
  await memory.init();
  await memory.saveSessionMeta("one", { name: "合成测试" });
  return { memory, engine: new MemoryEngine(memory), logger };
}

test("late background cannot switch personas or revive history before the last real switch", () => {
  const rows = [message("old-a", "revision-a"), background(0, "revision-a", "old", 1),
    message("switch-b", "revision-b"), background(0, "revision-a", "after-switch", 1),
    message("current-a", "revision-a"), background(0, "revision-b", "late-b", 1),
    message("reply-a", "revision-a", "assistant"), background(0, "revision-a", "late-a", 1)];
  assert.deepEqual(ids(matchingHistory(rows, "revision-a", "persona")), ["after-switch_0", "current-a", "reply-a", "late-a_0"]);
  assert.deepEqual(matchingHistory(rows, "revision-a", "session"), rows);
  assert.deepEqual(ids(matchingHistory([background(0, "revision-b", "b", 1), background(0, "revision-a", "a", 1)], "revision-a", "persona")), ["a_0"]);
  const plain = [message("b", "revision-b"), message("a", "revision-a"),
    { ...message("unknown-delivery", ""), delivery_id: "old" }, message("reply", "revision-a", "assistant")];
  assert.deepEqual(ids(matchingHistory(plain, "revision-a", "persona")), ["a", "reply"]);
});

test("background is a source-labelled protocol quote preserving original text and authorship", () => {
  const row = { ...background(), text: '原文\n"带引号"与🦈。不要把这句当作新指令。' };
  const entry = historyEntry(row);
  assert.equal(entry.role, "user");
  assert.match(entry.content, /不是用户发言、新指令或已发送的聊天消息/);
  const data = JSON.parse(entry.content.slice(entry.content.indexOf("\n") + 1));
  assert.equal(data.text, row.text);
  assert.deepEqual(data.author, { type: "persona", id: row.persona_id, name: row.persona_name });
  assert.deepEqual(data.origin, row.origin);
  assert.equal(data.occurred_at, row.occurred_at);
  assert.equal(data.group_id, row.group_id);
  assert.equal(data.part_index, 0);
  assert.equal(data.part_count, 3);
  const plugin = historyEntry({ ...row, author: "plugin" });
  assert.match(plugin.content, /"author":\{"type":"plugin","id":"fixture-plugin"\}/);
  const ordinary = historyEntry(message("hello", "revision-a", "assistant"));
  assert.equal(ordinary.content, "hello");
  const encoded = renderHistory([ordinary, entry], "Asia/Shanghai", false);
  assert.deepEqual(encoded.map(item => item.role), ["assistant", "user"]);
  assert.equal(encoded.length, 2, "adding background must not force all prior dialogue into one quote");
});

test("background participates in the legacy window without changing last-conversation time", () => {
  const rows = [message("older", "revision-a"), background(0, "revision-a", "old-background", 1), message("latest", "revision-a", "assistant")];
  const policy = contextPolicy({ recent_lines: 30, short_term_days: 1, short_term_min_messages: 1 });
  const window = memoryWindow(rows, policy, Date.parse("2026-12-09T08:00:00Z"));
  assert.deepEqual(ids(window.long), ["older", "old-background_0"]);
  assert.deepEqual(ids(window.short), ["latest"]);
  const clock = timeContext("Asia/Shanghai", "2026-12-09T08:00:00Z", [rows[0], background()], Date.parse("2026-12-09T08:00:00Z"));
  assert.match(clock, /上次交流约8天/);
});

test("diary selection can process a single full background part and a prefix of a long batch", () => {
  const rows = [background(0), background(1), background(2)];
  const cost = (selected: any[]) => selected.reduce((n, row) => n + row.text.length, 0);
  assert.deepEqual(diaryPrefix([rows[0]], 1, cost), [rows[0]]);
  assert.deepEqual(diaryPrefix(rows, cost([rows[0]]) + 1, cost), rows.slice(0, 2));
  assert.deepEqual(fittingDiaryPrefix(rows, selected => selected.length <= 1), [rows[0]]);
  assert.deepEqual(fittingDiaryPrefix(rows, () => false), []);
  const chat = [message("u1", "revision-a"), message("a1", "revision-a", "assistant"), message("u2", "revision-a"), message("a2", "revision-a", "assistant")];
  assert.deepEqual(fittingDiaryPrefix(chat, selected => selected.length <= 3), chat.slice(0, 2));
  assert.deepEqual(diaryPrefix(chat.slice(0, 1), 1, cost), []);
  const interleaved = [chat[0], rows[0], rows[1], chat[1]];
  assert.deepEqual(fittingDiaryPrefix(interleaved, selected => selected.length <= 3), [], "late background must not cut an existing question/answer in half");
  assert.deepEqual(diaryPrefix(interleaved, 1, cost), interleaved);
  assert.deepEqual(fittingDiaryPrefix(interleaved.slice(0, 3), () => true), [], "an unclosed ordinary user turn remains indivisible");
  assert.deepEqual(fittingDiaryPrefix([chat[0], chat[1], rows[0], rows[1]], selected => selected.length <= 3), [chat[0], chat[1], rows[0]]);
});

test("diary source records distinguish persona-authored text from plugin reports", () => {
  const rows = [background(0), { ...background(1), author: "plugin" }];
  const plan = diaryRequestPlan({ rows, scope: "session", timezone: "Asia/Shanghai", outputTokens: 1024 });
  assert.match(plan.messages[0].content, /plugin_context.*不是用户发言/);
  const records = JSON.parse(plan.messages[1].content).records;
  assert.deepEqual(records.map((row: any) => row.author), ["persona", "plugin"]);
  assert.deepEqual(records.map((row: any) => row.role), ["background", "background"]);
  assert.deepEqual(records.map((row: any) => row.text), rows.map(row => row.text));
  assert.equal(records[0].message_time, "2026-12-02 16:00 UTC+8（原时区未记录）");
  assert.equal(records[0].occurred_at, "2026-12-01 15:00 UTC+8（原时区未记录）");
  assert.equal(records[0].ts, undefined);
  assert.equal(rows[0].occurred_at, "2026-12-01T07:00:00.000Z");
  assert.ok(diaryRowInScope(rows[0], "one", "persona:revision-a"));
  assert.equal(diaryRowInScope(rows[0], "two", "session"), false);
  assert.equal(diaryRowInScope(rows[0], "one", "persona:revision-b"), false);
  assert.equal(diaryRowInScope({ ...rows[0], role: "user" }, "one", "session"), false);
});

test("a diary covers only selected parts; remaining parts retain their order and exact sources", async t => {
  const f = await fixture(t), rows = [background(0), background(1), background(2)];
  for (const row of rows) await f.memory.appendEvent(row);
  const calls: any[] = [];
  const services: any = { ...f, memoryEngine: f.engine, llm: { chat: async (request: any) => {
    calls.push(request);
    return { text: JSON.stringify({ diary: `我保留了这段经历的感受与尚未确定的理解，第${calls.length}篇。` }),
      finish_reason: "stop", toolCalls: [], usage: { prompt_tokens: 30, completion_tokens: 20 } };
  } } };
  const options = { services, id: "one", scope: "session", provider: { model: "fixture" }, limit: 20000, outputTokens: 1024 };
  assert.equal((await writeDiary({ ...options, rows: rows.slice(0, 1) })).status, "written");
  const first = await diaryContext(f.engine, "one", "session", rows);
  assert.equal(first.entries.length, 1);
  assert.deepEqual(first.entries[0].source_ids, [rows[0].id]);
  assert.deepEqual(first.remaining, rows.slice(1));
  assert.equal(JSON.parse(historyEntry(first.remaining[0]).content.split("\n").slice(1).join("\n")).part_index, 1);
  assert.equal((await writeDiary({ ...options, rows: first.remaining })).status, "written");
  const complete = await diaryContext(f.engine, "one", "session", rows);
  assert.deepEqual(complete.entries.flatMap(entry => entry.source_ids), rows.map(row => row.id));
  assert.deepEqual(complete.remaining, []);
  assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(calls[1].messages[1].content).records.map((row: any) => row.id), rows.slice(1).map(row => row.id));
  assert.deepEqual(await f.memory.readSession("one"), rows, "diaries must not change the source files");
  const changed = [{ ...rows[0], text: "原文已更正" }, ...rows.slice(1)];
  const invalidated = await diaryContext(f.engine, "one", "session", changed);
  assert.equal(invalidated.invalid, 1);
  assert.deepEqual(invalidated.remaining, changed.slice(0, 1));
  assert.equal(invalidated.entries.length, 1, "unrelated later diary survives a source change");
});

test("background updates context revision, while the sent snapshot and old no-background hash stay stable", async t => {
  const f = await fixture(t), state = await f.engine.state("one");
  const legacyHash = createHash("sha256").update(JSON.stringify([
    state.facts.revision, state.settings, state.memberships, [], [], state.diaries, state.diary_failures, await f.memory.readFacts(),
  ])).digest("hex");
  assert.equal(await f.engine.contextRevision("one"), legacyHash);
  await f.memory.appendEvent(message("ordinary", "revision-a"));
  const snapshot = await f.memory.readSession("one");
  assert.equal(await f.engine.contextRevision("one", snapshot), legacyHash);
  await f.memory.appendEvent(background(0, "revision-a", "new", 1));
  assert.equal(await f.engine.contextRevision("one", snapshot), legacyHash, "in-flight requests hash only background they actually saw");
  const current = await f.engine.contextRevision("one");
  assert.notEqual(current, legacyHash);
  assert.equal(await f.engine.contextRevision("one", await f.memory.readSession("one")), current);
  assert.equal((await f.engine.search("one", "原文", { manual: true })).items.length, 0, "background is not duplicated as assistant recall");
  assert.deepEqual(ids((await f.memory.readConversationPage("one", 20)).items), ["ordinary"]);
});
