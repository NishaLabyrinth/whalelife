/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateTokens } from "../core/memory-engine.ts";
import { diaryRequestPlan, planDiaryBatch } from "../core/memory-diary.ts";
import { DIARY_MAX_CHARS, validateDiaryState } from "../core/memory-diary-state.ts";

const provider = { base_url: "https://api.deepseek.com/v1", model: "deepseek-flash",
  parameters: { max_tokens: 512, max_completion_tokens: 1024 } };
const message = (index: number, size: number) => ({ id: "row_" + index, type: "message",
  role: index % 2 ? "assistant" : "user", text: "鲸".repeat(size), ts: "2026-12-01T00:00:00Z" });
const options = { provider, scope: "session", timezone: "Asia/Shanghai", reasoningLanguage: "zh" as const,
  limit: 1_048_576, requestBudget: 1_048_064, remaining: Infinity, reduction: 1_048_576 * 0.3,
  cost: (rows: any[]) => estimateTokens(JSON.stringify(rows)) };
const input = (rows: any[]) => diaryRequestPlan({ ...options, rows, outputTokens: 0 }).reserved;

test("diary inputs expose one local message date across midnight, preserving the four regression anchors", () => {
  const dates = [
    ["2026-10-01T05:48:55.985Z", "2026-10-01 13:48"],
    ["2026-10-13T17:18:59.240Z", "2026-10-14 01:18"],
    ["2026-10-17T20:10:50.994Z", "2026-10-18 04:10"],
    ["2026-10-25T20:05:38.517Z", "2026-10-26 04:05"],
    ["2026-12-31T15:59:59.999Z", "2026-12-31 23:59"],
    ["2026-12-31T16:00:00.000Z", "2027-01-01 00:00"],
  ];
  const rows = dates.map(([ts], i) => ({ ...message(i, 4), ts, text: "明天见，12 月 24 日改到南门。" }));
  const original = structuredClone(rows);
  const { messages } = diaryRequestPlan({ ...options, rows, outputTokens: 1024 });
  const payload = JSON.parse(messages[1].content);
  assert.equal(payload.written_at, undefined);
  assert.equal(payload.records.length, rows.length);
  for (const [i, record] of payload.records.entries()) {
    assert.equal(record.message_time, dates[i][1] + " UTC+8（原时区未记录）");
    assert.equal(record.text, original[i].text);
    assert.equal(record.ts, undefined);
    assert.equal(record.occurred_at, undefined);
    assert.ok(!messages[1].content.includes(original[i].ts));
  }
  assert.deepEqual(rows, original);
});

test("diary rendering uses the row's original zone and the offset at each instant, even across DST", () => {
  const rows = [
    { ...message(0, 4), timezone: "America/New_York", ts: "2026-03-09T04:05:00Z", occurred_at: "2026-03-08T04:55:00Z" },
    { ...message(1, 4), timezone: "Asia/Kathmandu", ts: "2026-01-01T23:30:00+08:00" },
    { ...message(2, 4), timezone: "Unknown/Invalid", occurred_at: "2026-11-01T00:00:00Z" },
    { ...message(3, 4), ts: "2026-10-25T23:00:00", occurred_at: "invalid" },
  ];
  const { messages } = diaryRequestPlan({ ...options, rows, outputTokens: 1024 });
  const { records } = JSON.parse(messages[1].content);
  assert.equal(records[0].message_time, "2026-03-09 00:05 UTC-4");
  assert.equal(records[0].occurred_at, "2026-03-07 23:55 UTC-5");
  assert.equal(records[1].message_time, "2026-01-01 21:15 UTC+5:45");
  assert.match(records[2].message_time, /原时区无效/);
  assert.match(records[2].occurred_at, /原时区无效/);
  assert.match(records[3].message_time, /时间未记录或无效/);
  assert.match(records[3].occurred_at, /时间未记录或无效/);
});

for (const model of ["deepseek-flash", "deepseek-v4-pro"]) {
  test(model + " plans the shortest complete prefix to go from 80% to 50% in a 1M window", () => {
    const rows = Array.from({ length: 140 }, (_, i) => message(i, 4000));
    const plan = planDiaryBatch({ ...options, provider: { ...provider, model }, rows });
    assert.ok(plan.outputTokens >= 30_000 && plan.outputTokens <= 50_000);
    assert.equal(plan.rows.length % 2, 0);
    assert.deepEqual(plan.rows, rows.slice(0, plan.rows.length));
    assert.ok(plan.rows.length < rows.length);
    assert.ok(options.cost(plan.rows) >= options.reduction + plan.outputTokens);
    assert.ok(options.cost(plan.rows.slice(0, -2)) < options.reduction + plan.outputTokens);
    assert.ok(input(plan.rows) + plan.outputTokens <= options.limit);
  });
}

test("a large window with little material reserves only a small output", () => {
  const rows = [message(0, 600), message(1, 600)];
  const plan = planDiaryBatch({ ...options, rows });
  assert.deepEqual(plan.rows, rows);
  assert.ok(plan.outputTokens >= 256 && plan.outputTokens < 1024);
});

test("a declared model output ceiling bounds extended batches independently of chat parameters", () => {
  const rows = Array.from({ length: 60 }, (_, i) => message(i, 4000));
  const connection = { model: "other", max_output_tokens: 18_000, parameters: { max_tokens: 128 } };
  const plan = planDiaryBatch({ ...options, rows, provider: connection });
  assert.ok(plan.outputTokens > 8192 && plan.outputTokens <= connection.max_output_tokens);
  assert.ok(plan.rows.length > 0 && plan.rows.length < rows.length);
  assert.ok(input(plan.rows) <= connection.max_output_tokens * 10);
  assert.ok(input(rows.slice(0, plan.rows.length + 2)) > connection.max_output_tokens * 10);
  const tooSmall = planDiaryBatch({ ...options, rows, provider: { ...connection, max_output_tokens: 128 } });
  assert.equal(tooSmall.rows.length, 0);
  assert.ok(tooSmall.reason && !tooSmall.budgetLimited);
});

test("a balance below the one-shot cost takes the largest affordable complete prefix", () => {
  const rows = Array.from({ length: 60 }, (_, i) => message(i, 4000));
  const remaining = 360_000;
  const plan = planDiaryBatch({ ...options, rows, remaining });
  const next = rows.slice(0, plan.rows.length + 2);
  assert.ok(plan.rows.length > 0 && plan.rows.length < rows.length);
  assert.equal(plan.rows.length % 2, 0);
  assert.ok(input(plan.rows) + plan.outputTokens <= remaining);
  assert.ok(input(next) + Math.ceil(options.cost(next) / 10) > remaining);
});

test("unknown output limits keep the compatibility batch even with large chat generation parameters", () => {
  const rows = Array.from({ length: 32 }, (_, i) => message(i, 1400));
  for (const connection of [
    { ...provider, base_url: "https://api.deepseek.com.example/v1" },
    { ...provider, model: "deepseek-other" },
    { ...provider, protocol: "other" },
    { ...provider, base_url: "invalid" },
  ]) {
    const plan = planDiaryBatch({ ...options, rows, provider: { ...connection,
      parameters: { max_tokens: 300_000, max_completion_tokens: 300_000, max_output_tokens: 300_000 } } });
    assert.equal(plan.outputTokens, 8192);
    assert.ok(plan.rows.length > 0 && plan.rows.length < rows.length);
    assert.ok(input(plan.rows) <= 4 * plan.outputTokens);
  }
});

test("small windows and low balances retain their reservation and full wire cost checks", () => {
  const rows = Array.from({ length: 34 }, (_, i) => message(i, 500));
  for (const [limit, remaining, expected] of [[10_000, Infinity, 948], [20_000, Infinity, 1948],
    [options.limit, 20_000, 4000], [options.limit, 9000, 1800]]) {
    const plan = planDiaryBatch({ ...options, rows, limit, requestBudget: limit - 512, remaining });
    assert.equal(plan.outputTokens, expected);
    assert.ok(plan.rows.length > 0 && plan.rows.length % 2 === 0);
    assert.ok(input(plan.rows) + plan.outputTokens <= Math.min(limit, remaining));
    assert.ok(input(rows.slice(0, plan.rows.length + 2)) + plan.outputTokens > Math.min(limit, remaining));
  }
});

test("the truncation ceiling includes wire metadata and never splits a turn or background part", () => {
  const background = { ...message(3, 600), type: "plugin_context", role: "background", author: "plugin",
    group_id: "context", owner: "demo", part_index: 0, part_count: 2 };
  const first = [message(0, 300), message(2, 400), background, message(1, 300)];
  const rows = [...first, message(6, 300), message(7, 600)];
  const parts = [background, { ...background, id: "row_4", part_index: 1 }];
  assert.deepEqual(planDiaryBatch({ ...options, rows, maxInputTokens: input(first) }).rows, first);
  assert.deepEqual(planDiaryBatch({ ...options, rows: parts, maxInputTokens: input([background]) }).rows, [background]);
  const blocked = planDiaryBatch({ ...options, rows, maxInputTokens: input(first) - 1 });
  assert.equal(blocked.rows.length, 0);
  assert.ok(blocked.reason && !blocked.budgetLimited);
});

test("subsequent batches after truncation retain output headroom within both hard budgets", () => {
  const rows = Array.from({ length: 32 }, (_, i) => message(i, 4000));
  const maxInputTokens = input(rows.slice(0, 24));
  for (const remaining of [Infinity, 155_000]) {
    const plan = planDiaryBatch({ ...options, rows, remaining, maxInputTokens });
    assert.ok(plan.rows.length > 0 && plan.rows.length <= 24);
    assert.equal(plan.outputTokens, Math.ceil(options.cost(plan.rows) / 5));
    assert.ok(input(plan.rows) <= maxInputTokens);
    assert.ok(input(plan.rows) + plan.outputTokens <= Math.min(remaining, options.limit));
  }
});

test("only an unaffordable first exchange signals a daily budget stop", () => {
  const rows = [message(0, 2000), message(1, 2000)];
  for (const remaining of [0, 900, 7000]) {
    const plan = planDiaryBatch({ ...options, rows, remaining });
    assert.equal(plan.rows.length, 0);
    assert.equal(plan.budgetLimited, true);
  }
  for (const plan of [
    planDiaryBatch({ ...options, rows, limit: 5000, requestBudget: 4488, remaining: 0 }),
    planDiaryBatch({ ...options, rows: rows.slice(0, 1), remaining: 0 }),
    planDiaryBatch({ ...options, rows, reduction: 0 }),
  ]) {
    assert.equal(plan.rows.length, 0);
    assert.ok(plan.reason && !plan.budgetLimited);
  }
});

test("version 1 diaries accept longer outputs and retain an absolute Unicode storage limit", () => {
  const state = (text: string) => ({ diaries: [{ id: "diary", version: 1, session: "one", scope: "session",
    source_ids: ["row_0"], source_revision: "a".repeat(64), created_at: "2026-12-01T00:00:00Z",
    time_range: { incomplete: true }, text }] });
  for (const text of ["旧日记", "🐳".repeat(50_000), "x".repeat(DIARY_MAX_CHARS)])
    validateDiaryState(state(text));
  assert.throws(() => validateDiaryState(state("x".repeat(DIARY_MAX_CHARS + 1))), /日记正文/);
});
