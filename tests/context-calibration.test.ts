/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Memory } from "../core/memory.ts";
import { MemoryEngine, estimateTokens } from "../core/memory-engine.ts";
import { ModelImageInputUnsupportedError } from "../core/model-http.ts";
import { Sessions } from "../core/session.ts";
import { promptText } from "../core/tool-content.ts";
import { pluginOrigin, renderHistory, type HistoryFormat } from "../core/provenance.ts";
import { historyEntries, historyEntry } from "../core/context-material.ts";
import { diarySourceRevision } from "../core/memory-diary.ts";
import { collectTimes } from "../core/time.ts";
import { persona } from "../core/persona.ts";
import { prepareSessionBackground } from "../core/session-background.ts";
import { calibrationKey, captureSample, contextCalibration } from "../core/context-calibration.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const id = "one", reserve = 1024;
const picture = () => ({ type: "image" as const, mimeType: "image/png" as const,
  data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]) });
async function fixture(t: TestContext, occupied: number, count = 20, size = 1600) {
  const root = await temporaryDirectory("whale-context-calibration-");
  const logger: any = { info() {}, warn() {}, error() {} };
  const config = {
    providers: [{ id: "fixture", protocol: "openai-compatible", base_url: "https://unused.invalid/v1" }],
    models: [{ id: "chat", provider: "fixture", name: "Chat", type: "chat", model: "model-a",
      enabled: true, context_window: 1_000_000, parameters: { max_tokens: reserve } }],
    model_bindings: { chat: "chat" },
    personas: { a: { name: "甲", file: "persona.md", model: "chat" }, b: { name: "乙", file: "persona.md", model: "chat" } },
    channels: { web: { persona: "a", permission: "off" } },
    memory: { diary_enabled: true, compression_trigger_percent: 80, compression_target_percent: 50 },
  };
  const mock = { ratio: 0.45 as number | undefined, lookup: false, rejectImage: false };
  const chat: { estimated: number; measured?: number; toolResult: boolean; image: boolean }[] = [];
  const diary: { sources: string[]; input: number; output: number }[] = [];
  const tools = {
    list: () => [{ type: "function", function: { name: "lookup", parameters: { type: "object" } } }],
    entries: new Map([["lookup", { origin: { plugin: "fixture" } }]]),
    call: async () => ({ ok: true, result: "工具资料".repeat(4000) }),
  };
  const llm = { chat: async (request: any) => {
    if (request.max_tokens) {
      const records = JSON.parse(request.messages[1].content).records;
      const input = estimateTokens(JSON.stringify(request.messages));
      diary.push({ sources: records.map((r: any) => r.id), input, output: request.max_tokens });
      return { text: JSON.stringify({ diary: "我和用户讨论了合成示例，细节可核对原文。" }), toolCalls: [],
        finish_reason: "stop", usage: { prompt_tokens: input, completion_tokens: 26 } };
    }
    const estimated = estimateTokens(promptText(request.messages) + JSON.stringify(request.tools));
    const toolResult = request.messages.some((m: any) => m.role === "tool");
    const image = request.messages.some((m: any) => Array.isArray(m.content) &&
      m.content.some((part: any) => part.type === "image_url"));
    if (image && mock.rejectImage) throw new ModelImageInputUnsupportedError("no vision");
    const measured = mock.ratio === undefined ? undefined : Math.round(estimated * (toolResult ? 1.25 : mock.ratio));
    chat.push({ estimated, measured, toolResult, image });
    const lookup = mock.lookup && !toolResult;
    return { text: lookup ? "" : "收到。", toolCalls: lookup ? [{ id: "lookup-1", name: "lookup", arguments: "{}" }] : [],
      usage: measured === undefined ? undefined : { prompt_tokens: measured, completion_tokens: 15,
        prompt_cache_hit_tokens: Math.floor(measured * 0.7) } };
  } };
  const open = async () => {
    const memory = new Memory(join(root, "memory"), logger), engine = new MemoryEngine(memory);
    const sessions = new Sessions(root, config, { logger, memory, memoryEngine: engine, tools, llm });
    t.after(async () => { await sessions.close(); await memory.queue; });
    await memory.init();
    return { memory, engine, sessions, status: () => sessions.contextStatus(id),
      ask: async (text: string) => {
        await sessions.chat(id, text, () => {});
        await sessions.diaries.wait(id);
      } };
  };
  const app = await open();
  await writeFile(join(root, "persona.md"), "我是合成测试伙伴。");
  await app.memory.saveSessionMeta(id, {});
  await app.engine.settings(id, { ...(await app.engine.state(id)).settings, recall_tokens: 0, daily_memory_tokens: 500_000 }, []);
  for (let i = 0; i < count; i++) await app.memory.appendEvent({ session: id, type: "message",
    role: i % 2 ? "assistant" : "user", text: "合成对话 " + i + "。" + "鲸".repeat(size),
    ts: new Date(Date.now() - 86_400_000 + i * 1000).toISOString() });
  const baseline = (await app.status()).context_estimate.total_tokens;
  config.models[0].context_window = Math.ceil(baseline / occupied);
  return { ...app, root, config, mock, chat, diary, open, tools };
}

// Reconstruct a persisted pre-upgrade conversation without making a paid request.
async function upgradeFixture(t: TestContext, previous: boolean | "hybrid" | "fallback", count = 60, archivedTool = false) {
  const f = await fixture(t, 0.2, 1);
  f.config.providers[0].base_url = "https://api.deepseek.com/v1";
  f.config.models[0].model = "deepseek-flash";
  f.config.channels.web.permission = previous === false ? "off" : "full";
  const p = await persona(f.root, f.config, "a");
  const zone = "Asia/Shanghai", tools = previous === false ? [] : f.tools.list();
  const format: HistoryFormat = typeof previous === "boolean" ? previous :
    { hybrid: p.revision, ...(previous === "fallback" ? { quoteAll: true } : {}) };
  const rows = Array.from({ length: count }, (_, i) => ({
    session: id, id: "ev_" + i, type: "message", role: i % 2 ? "assistant" : "user", timezone: zone,
    ts: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(), origin: { channel: "web", plugin: "core", platform: "控制台" },
    channel: "web", peer: id, account: "local", persona_revision: p.revision,
    text: "上周末我们在湖边拍了几张相片，今天整理相册时我又找到一张特别喜欢的，想放在第一张旁边。".repeat(3),
  }));
  if (archivedTool) rows[0].role = "tool";
  if (previous === "hybrid") for (let i = 1; i < rows.length - 2; i += 2) {
    Object.assign(rows[i], { channel: "bridge", origin: { channel: "bridge", plugin: "bridge" },
      account: "bot", peer: "direct:" + "a".repeat(100), delivery_id: "delivery_" + i, delivery_status: "sent" });
  }
  const prefix = rows.slice(0, -2), remaining = archivedTool ? prefix.slice(1) : prefix;
  const entries = archivedTool ? [{ version: 1 as const, id: "archived", scope: "session", session: id,
    text: "之前的合成资料", source_ids: [rows[0].id], source_revision: diarySourceRevision([rows[0]]),
    created_at: rows[1].ts, ...collectTimes(undefined, [rows[0]]) }] : [];
  const material = previous === "hybrid" ? remaining.map((row, i) => ({ ...historyEntry(row), dialogue: "chat",
    content: (i % 2 ? "【由助手本人发出的历史消息】\n" : "") + row.text })) : historyEntries(remaining, format);
  const local = estimateTokens(JSON.stringify(renderHistory(material, zone, format))) + 1000;
  const reported = count === 4600 ? 600_000 : Math.round(local * 0.45);
  const key = calibrationKey(p.provider, p.revision, "session", zone, "stable", format, tools);
  const sample = captureSample(key, prefix, rows.at(-2), { entries, remaining, invalid: 0 }, local, reported, format);
  assert.ok(sample);
  if (previous === "hybrid") {
    // The first hybrid release predates delivery route labels and fingerprints.
    const old = rows.slice(0, -1).map((row, i) => [row.id, { ...historyEntry(row), dialogue: i % 2 ? "sent" : "chat" }]);
    sample.history = createHash("sha256").update(JSON.stringify(old)).digest("hex");
  }
  const [path] = await f.memory.episodePaths(id);
  Object.assign(rows.at(-1)!, { context_sample: sample });
  await writeFile(path, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  if (archivedTool) await f.engine.commitDiary(id, entries[0]);
  f.config.models[0].context_window = count === 4600 ? 1_048_576 : Math.round(local * 0.85);
  return { ...f, reported, key, rows, path, local };
}

test("DeepSeek upgrade: 4600 messages, 600K measured and >1M local must not block chat or charge a diary", async t => {
  const f = await upgradeFixture(t, true, 4600);
  const before = await f.status();
  t.diagnostic(`estimated input after upgrade: ${before.context_estimate.input_tokens}, old reported input: ${f.reported}`);
  assert.ok(f.local > before.model.context_window!);
  near(before.context_estimate.input_tokens, f.reported, 2500);
  assert.equal(before.context_estimate.calibrated, true);
  await f.ask("接着聊");
  assert.equal(f.chat.length, 1);
  assert.ok(f.chat[0].estimated > before.model.context_window!);
  assert.equal(f.diary.length, 0);
  const state = await f.engine.state(id);
  assert.equal(state.usage.memory.requests, 0);
  assert.equal(state.daily.reserved, 0);
  assert.equal(state.diary_job, undefined);
  assert.equal(state.diaries.length, 0);
  const stored = await f.memory.readSession(id);
  assert.equal(stored.length, 4602);
  assert.notEqual(stored.at(-1).context_sample.key, f.key);
  near((await f.status()).context_estimate.input_tokens, f.chat[0].measured!);
});

test("DeepSeek upgrade: an archived tool row does not change the old ordinary layout", async t => {
  const f = await upgradeFixture(t, false, 60, true);
  assert.equal((await f.status()).context_estimate.calibrated, true);
  f.mock.ratio = undefined;
  await f.ask("接着上次继续");
  assert.equal(f.diary.length, 0);
  assert.deepEqual((await f.engine.state(id)).diaries.map(entry => entry.id), ["archived"]);
});

test("DeepSeek upgrade: new recipient labels count for capacity but do not trigger paid work on their own", async t => {
  const f = await upgradeFixture(t, "hybrid", 120);
  const first = (await f.status()).context_estimate;
  assert.equal(first.calibrated, true);
  assert.ok(first.input_tokens > f.reported + 3000);
  f.config.models[0].context_window = Math.round(first.total_tokens / 0.86);
  f.mock.ratio = undefined;
  await f.ask("升级后的第一句");
  assert.equal(f.diary.length, 0);
  f.mock.ratio = 0.3;
  await f.ask("更新实测样本");
  assert.equal(f.diary.length, 0);
  assert.equal((await f.status()).context_estimate.calibrated, true);
  const stored = await f.memory.readSession(id);
  stored[1].peer = "direct:bob";
  await writeFile(f.path, stored.map(row => JSON.stringify(row)).join("\n") + "\n");
  assert.notEqual((await f.status()).context_estimate.calibrated, true);
});

test("DeepSeek upgrade: invalid counters cannot overwrite the verified sample or cause a false diary", async t => {
  const f = await upgradeFixture(t, true);
  for (const ratio of [0, 0.15, 3.1]) {
    f.mock.ratio = ratio;
    await f.ask("用量异常");
    assert.equal((await f.memory.readSession(id)).at(-1).context_sample.key, f.key);
    assert.equal(f.diary.length, 0);
  }
  f.mock.ratio = 0.45;
  await f.ask("恢复用量");
  assert.notEqual((await f.memory.readSession(id)).at(-1).context_sample.key, f.key);
});

test("DeepSeek upgrade: disabled diaries stay disabled even when the raw estimate exceeds the window", async t => {
  const f = await upgradeFixture(t, true);
  f.config.memory.diary_enabled = false;
  f.mock.ratio = undefined;
  await f.ask("保留全文");
  assert.ok(f.chat[0].estimated > f.config.models[0].context_window);
  assert.equal(f.diary.length, 0);
  assert.equal((await f.status()).context_estimate.calibrated, true);
});

test("DeepSeek upgrade: genuine new text still counts at full cost when the provider omits usage", async t => {
  const f = await upgradeFixture(t, true, 120);
  f.mock.ratio = undefined;
  await f.ask("继续");
  assert.equal(f.diary.length, 0);
  const before = (await f.status()).context_estimate.total_tokens;
  const threshold = f.config.models[0].context_window * 0.8;
  assert.ok(before < threshold);
  await f.ask("鲸".repeat(Math.ceil((threshold - before + 600) / 1.5)));
  assert.ok(f.diary.length > 0);
});

test("DeepSeek upgrade: recipient overhead alone cannot bypass a hard limit or start a diary", async t => {
  const f = await upgradeFixture(t, "hybrid", 120);
  const original = await f.memory.readSession(id);
  const before = (await f.status()).context_estimate.total_tokens;
  f.config.models[0].context_window = before - 300;
  await assert.rejects(f.ask("继续"), /已达到模型容量/);
  assert.equal(f.chat.length, 0);
  assert.equal(f.diary.length, 0);
  assert.equal((await f.engine.state(id)).daily.reserved, 0);
  // A rejected request still preserves the user's new message, exactly once.
  const retained = await f.memory.readSession(id);
  assert.deepEqual(retained.slice(0, -1), original);
  assert.equal(retained.at(-1).role, "user");
  assert.equal(retained.at(-1).text, "继续");
});

test("DeepSeek upgrade: a quoted fallback cannot cross a change to disabled thinking", async t => {
  const f = await upgradeFixture(t, "fallback");
  Object.assign(f.config.models[0].parameters, { thinking: { type: "disabled" } });
  assert.notEqual((await f.status()).context_estimate.calibrated, true);
});

for (const mode of [false, true, "fallback"] as const) test("DeepSeek upgrade survives missing usage, restart and a genuine trigger: " + mode, async t => {
  const f = await upgradeFixture(t, mode);
  f.mock.ratio = undefined;
  await f.ask("服务暂时漏报用量");
  const first = (await f.status()).context_estimate;
  near(first.input_tokens, f.reported, 1800);
  assert.equal(first.calibrated, true);
  assert.equal(f.diary.length, 0);
  await f.sessions.close();
  const reopened = await f.open();
  assert.equal((await reopened.status()).context_estimate.calibrated, true);
  await reopened.ask("漏报仍能继续");
  assert.equal(f.diary.length, 0);
  f.mock.ratio = 0.76;
  await reopened.ask("确实达到阈值");
  assert.ok(f.chat.at(-1)!.measured! + reserve >= f.config.models[0].context_window * 0.8);
  assert.ok(f.diary.length > 0);
});

test("DeepSeek upgrade does not transfer across model, tools or changed history", async t => {
  const f = await upgradeFixture(t, true);
  assert.equal((await f.status()).context_estimate.calibrated, true);
  f.config.models[0].model = "deepseek-v4-pro";
  assert.notEqual((await f.status()).context_estimate.calibrated, true);
  f.config.models[0].model = "deepseek-flash";
  f.config.channels.web.permission = "off";
  assert.notEqual((await f.status()).context_estimate.calibrated, true);
  f.config.channels.web.permission = "full";
  f.rows[0].text = "已修订";
  await writeFile(f.path, f.rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  assert.notEqual((await f.status()).context_estimate.calibrated, true);
});

function near(actual: number, expected: number, tolerance = 500) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${expected} ± ${tolerance}, got ${actual}`);
}

test("a normal measured first prompt prevents a false diary charge and survives restart", async t => {
  const f = await fixture(t, 0.84);
  const before = (await f.status()).context_estimate;
  assert.ok(before.percent! >= 80 && before.percent! < 90);
  assert.notEqual(before.calibrated, true);
  await f.ask("第一轮");
  assert.equal(f.diary.length, 0);
  const first = await f.status(), measured = f.chat[0].measured!;
  assert.equal(first.context_estimate.calibrated, true);
  assert.equal(first.usage.input_tokens, measured);
  near(first.context_estimate.input_tokens, measured);
  assert.equal(first.context_estimate.total_tokens, first.context_estimate.input_tokens + reserve);
  assert.ok(first.context_estimate.percent! < 45);
  assert.equal(first.diary.budget_used, 0);
  await f.sessions.close();
  const reopened = await f.open();
  assert.deepEqual(await reopened.engine.recoverSummaries(), []);
  const restarted = (await reopened.status()).context_estimate;
  assert.equal(restarted.calibrated, true);
  near(restarted.input_tokens, first.context_estimate.input_tokens, 40);
  const extra = "新增消息".repeat(300);
  await reopened.memory.appendEvent({ session: id, type: "message", role: "user", text: extra });
  const added = (await reopened.status()).context_estimate;
  assert.equal(added.calibrated, true);
  near(added.input_tokens - restarted.input_tokens, estimateTokens(extra), 200);
  await reopened.ask("继续");
  assert.equal(f.chat.length, 2);
  assert.equal(f.diary.length, 0);
  near((await reopened.status()).context_estimate.input_tokens, f.chat[1].measured!);
  assert.equal((await reopened.engine.state(id)).usage.memory.requests, 0);
});

test("tool continuation usage stays visible but only the ordinary first prompt calibrates history", async t => {
  const f = await fixture(t, 0.3);
  f.config.channels.web.permission = "full";
  f.mock.lookup = true;
  await f.ask("请查询合成资料");
  assert.deepEqual(f.chat.map(c => c.toolResult), [false, true]);
  const [first, last] = f.chat;
  assert.ok(last.measured! > first.measured! * 3);
  const status = await f.status();
  assert.equal(status.context_estimate.calibrated, true);
  near(status.context_estimate.input_tokens, first.measured!);
  assert.equal(status.usage.input_tokens, last.measured);
  assert.equal(status.consumption.chat.input_tokens, first.measured! + last.measured!);
  assert.equal(f.diary.length, 0);
});

test("permission, model and persona changes invalidate an otherwise reusable measurement", async t => {
  const f = await fixture(t, 0.3);
  await f.ask("测试复用范围");
  const check = async (expected: boolean) => {
    const estimate = (await f.status()).context_estimate;
    assert.equal(estimate.calibrated === true, expected);
    near(estimate.input_tokens, expected ? f.chat[0].measured! : f.chat[0].estimated);
  };
  await check(true);
  f.config.channels.web.permission = "full";
  await check(false);
  f.config.channels.web.permission = "off";
  f.config.models[0].model = "model-b";
  await check(false);
  f.config.models[0].model = "model-a";
  f.config.channels.web.persona = "b";
  await check(false);
  assert.equal(f.chat.length, 1);
  assert.equal(f.diary.length, 0);
});

test("an edited history prefix invalidates the measurement even when the row count and length match", async t => {
  const f = await fixture(t, 0.4);
  await f.ask("记录校准基准");
  const before = await f.status();
  assert.equal(before.context_estimate.calibrated, true);
  // Simulate an offline correction inside the isolated fixture; keep every ID and timestamp.
  const records = await f.memory.readSession(id);
  const paths = await f.memory.episodePaths(id);
  assert.equal(paths.length, 1);
  records[0].text = records[0].text.replace("合成", "修订");
  await writeFile(paths[0], records.map(row => JSON.stringify(row)).join("\n") + "\n");
  const corrected = await f.status();
  assert.notEqual(corrected.context_estimate.calibrated, true);
  assert.ok(corrected.context_estimate.input_tokens > before.context_estimate.input_tokens * 2);
  await f.ask("继续交流");
  assert.equal((await f.status()).context_estimate.calibrated, true);
  assert.equal(f.diary.length, 0);
});

test("implausible latest usage falls back to the local estimate without reviving an older sample", async t => {
  const f = await fixture(t, 0.2);
  for (const ratio of [0, 0.15, 3.1]) {
    f.mock.ratio = 0.45;
    await f.ask("建立有效样本");
    assert.equal((await f.status()).context_estimate.calibrated, true);
    f.mock.ratio = ratio;
    await f.ask("后一笔用量缺失或异常");
    const status = await f.status();
    assert.notEqual(status.context_estimate.calibrated, true);
    near(status.context_estimate.input_tokens, f.chat.at(-1)!.estimated);
    f.mock.ratio = undefined;
    await f.ask("漏报也不能越过已经失效的样本");
    assert.notEqual((await f.status()).context_estimate.calibrated, true);
  }
  assert.equal(f.diary.length, 0);
});

test("missing usage keeps only the verified prefix across restarts and never fabricates billing", async t => {
  const f = await fixture(t, 0.84);
  await f.ask("第一轮有用量");
  assert.equal(f.diary.length, 0);
  const first = (await f.status()).context_estimate;
  f.mock.ratio = undefined;
  await f.ask("第二轮没有用量");
  const status = await f.status();
  assert.equal(status.usage, null);
  assert.equal(status.consumption.chat.input_tokens, f.chat[0].measured);
  assert.equal(status.context_estimate.calibrated, true);
  near(status.context_estimate.input_tokens, first.input_tokens);
  const next = await f.open();
  const extra = "补充".repeat(1300);
  await next.ask(extra);
  const later = await next.status();
  assert.equal(later.usage, null);
  near(later.context_estimate.input_tokens - first.input_tokens, estimateTokens(extra));
  assert.equal(f.diary.length, 0);
  f.mock.ratio = 0.91;
  await next.ask("新用量确实达到阈值");
  assert.ok(f.diary.length > 0);
  assert.ok((await next.status()).context_estimate.percent! <= 50);
});

test("diary selection never applies a measured ratio to added rows or counts fixed prompt as history", () => {
  const original = { id: "u", role: "user", text: "旧对话".repeat(50), ts: "2026-12-17T00:00:00Z" };
  const diary = { entries: [], invalid: 0, remaining: [original] };
  const sample = captureSample("key", [], original, diary, 20000, 8000);
  const rows = [original, { id: "a", role: "assistant", text: "回复", context_sample: sample }];
  const cal = contextCalibration("key", rows, { ...diary, remaining: rows }, "Asia/Shanghai", false)!;
  assert.equal(cal.input(90000), 78000);
  assert.equal(cal.history(100), 40);
  assert.equal(cal.history(90000) - cal.history(1000), 89000);
});

test("new material can cross the diary threshold even while usage is unavailable", async t => {
  const f = await fixture(t, 0.84);
  await f.ask("取得样本");
  f.mock.ratio = undefined;
  await f.ask("新增".repeat(4900));
  await f.ask("新增".repeat(4500));
  assert.ok(f.diary.length > 0);
});

test("missing usage without a matching sample still falls back to local estimation", async t => {
  const f = await fixture(t, 0.84);
  f.mock.ratio = undefined;
  await f.ask("从未获得输入用量");
  assert.equal((await f.status()).usage, null);
  assert.ok(f.diary.length > 0);
});

for (const permission of ["off", "full"] as const) test("temporary plugin input cannot initiate a diary or replace a verified sample: " + permission, async t => {
  const f = await fixture(t, 0.84, 10);
  await f.ask("普通对话校准");
  const before = (await f.status()).context_estimate;
  f.mock.ratio = 0.97;
  const route = { channel: "plugin", account: "probe", peer: id, persona: "a", permission,
    origin: pluginOrigin("probe", { platform: "probe", action: "核对" }) };
  await f.sessions.chat(id, "临时材料", () => {}, undefined, undefined, route, true);
  await f.sessions.diaries.wait(id);
  const after = await f.status();
  assert.equal(f.diary.length, 0);
  assert.equal(after.usage.input_tokens, f.chat[1].measured);
  assert.equal(after.context_estimate.calibrated, true);
  near(after.context_estimate.input_tokens, before.input_tokens);
  if (permission === "off") {
    await f.sessions.chat(id, "附加".repeat(5100), () => {}, undefined, undefined, route, true);
    await assert.rejects(f.sessions.chat(id, "溢出".repeat(7900), () => {}, undefined, undefined, route, true), /已达到模型容量/);
  }
  await f.sessions.diaries.wait(id);
  assert.equal(f.diary.length, 0);
  f.config.models[0].model = "changed";
  assert.notEqual((await f.status()).context_estimate.calibrated, true);
});

for (const permission of ["off", "full"]) test("plugin background uses the same preview and request calibration: " + permission, async t => {
  const f = await fixture(t, 0.84);
  f.config.channels.web.permission = permission;
  f.config.models[0].model = "deepseek-flash";
  await f.ask("普通轮次");
  await f.memory.appendContext(prepareSessionBackground("probe", {
    sessionId: id, persona: "a", key: "game", parts: ["此前的一局游戏"],
  }), { persona_id: "a", persona_name: "甲", persona_revision: "original" }, () => {});
  assert.equal((await f.status()).context_estimate.calibrated, true);
  await f.ask("继续");
  const after = await f.status();
  assert.equal(after.context_estimate.calibrated, true);
  near(after.context_estimate.input_tokens, f.chat[1].measured!);
  assert.equal(f.diary.length, 0);
});

test("one-off image usage cannot replace a safe text measurement or trigger a paid diary", async t => {
  const f = await fixture(t, 0.84);
  await f.ask("普通文本");
  const before = (await f.status()).context_estimate;
  assert.equal(before.calibrated, true);
  f.mock.ratio = 1.05;
  await f.sessions.chat(id, "本轮附图", () => {}, undefined, undefined, undefined, false,
    undefined, undefined, undefined, undefined, [picture()]);
  await f.sessions.diaries.wait(id);
  const after = await f.status();
  assert.deepEqual(f.chat.map(c => c.image), [false, true]);
  assert.ok(f.chat[1].measured! + reserve >= f.config.models[0].context_window * 0.8);
  assert.equal(after.usage.input_tokens, f.chat[1].measured);
  assert.equal(after.context_estimate.calibrated, true);
  near(after.context_estimate.input_tokens, before.input_tokens);
  assert.equal(f.diary.length, 0);
  f.mock.ratio = 0.45;
  await f.ask("继续普通交流");
  assert.equal(f.chat[2].image, false);
  assert.equal(f.diary.length, 0);
});

test("an image rejected on the first request stays temporary after the channel supplies a description", async t => {
  const f = await fixture(t, 0.84);
  await f.ask("普通文本");
  f.mock.rejectImage = true;
  f.mock.ratio = 1.05;
  let descriptions = 0;
  await f.sessions.chat(id, "请看图", () => {}, undefined, undefined, {
    channel: "fixture", account: "bot", peer: id, persona: "a", permission: "off",
    messageId: "picture", images: [picture()],
    async describeImages() { descriptions++; return "合成图片描述"; },
  });
  await f.sessions.diaries.wait(id);
  assert.equal(descriptions, 1);
  assert.equal(f.diary.length, 0);
  const status = await f.status();
  assert.equal(status.context_estimate.calibrated, true);
  near(status.context_estimate.input_tokens, f.chat[0].measured!);
});

test("a valid calibration admits a plain text request whose raw local estimate exceeds the window", async t => {
  const f = await fixture(t, 0.84);
  await f.ask("先取得历史的实测用量");
  const limit = f.config.models[0].context_window;
  const added = "新增".repeat(5200), delta = estimateTokens(added);
  const prior = f.chat[0];
  assert.ok(prior.estimated + delta + reserve > limit);
  assert.ok(prior.measured! + delta + reserve < limit * 0.8);
  // New material costs its full local estimate. Only the old history gets the discount.
  f.mock.ratio = (prior.measured! + delta) / (prior.estimated + delta);
  await f.ask(added);
  assert.equal(f.chat.length, 2);
  assert.ok(f.chat[1].estimated + reserve > limit);
  assert.ok(f.chat[1].measured! + reserve < limit * 0.8);
  const status = await f.status();
  assert.equal(status.context_estimate.calibrated, true);
  near(status.context_estimate.input_tokens, f.chat[1].measured!);
  assert.equal(f.diary.length, 0);
});

for (const [occupied, ratio] of [[0.92, 0.91], [0.68, 1.25]]) {
  test(`a measured trigger at local occupancy ${occupied} and ratio ${ratio} reaches the target in disjoint batches`, async t => {
    const f = await fixture(t, occupied, 48, 2600);
    f.mock.ratio = ratio;
    const original = await f.memory.readSession(id);
    await f.ask("触发轮的输入要保留");
    const limit = f.config.models[0].context_window;
    assert.ok((f.chat[0].measured! + reserve) / limit >= 0.8);
    assert.equal(f.chat.length, 1, "the actual first prompt is enough to decide the trigger");
    const status = await f.status(), state = await f.engine.state(id);
    assert.ok(f.diary.length >= 2, "the fallback model cannot fit this reduction into one diary");
    assert.equal(state.diaries.length, f.diary.length);
    assert.equal(state.diary_job, undefined);
    assert.deepEqual(state.diary_failures, {});
    assert.equal(status.context_estimate.calibrated, true, "surviving original history keeps its measured density");
    assert.ok(status.context_estimate.percent! <= 50);
    assert.equal(status.context_estimate.reserved_output_tokens, reserve);
    const sources = f.diary.flatMap(c => c.sources);
    assert.deepEqual(sources, original.slice(0, sources.length).map(row => row.id));
    assert.ok(sources.length < original.length);
    assert.ok(f.diary.every(c => c.output <= 8192 && c.input + c.output <= limit));
    assert.equal(state.daily.reserved, f.diary.reduce((sum, c) => sum + c.input + 26, 0));
  });
}
