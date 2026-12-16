/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { DIARY_TIMEOUT, type DiaryTimeoutPhase } from "../core/diary-timeout.ts";
import { LLM } from "../core/llm.ts";
import { Memory } from "../core/memory.ts";
import { MemoryEngine } from "../core/memory-engine.ts";
import { writeDiary } from "../core/memory-diary.ts";
import { DiaryTimeoutError, ModelRequestError } from "../core/model-http.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const provider = Object.freeze({
  model: "test-model", base_url: "https://unused.invalid/v1", timeout_seconds: 5,
  parameters: Object.freeze({ temperature: 0.3 }),
});
const input = { provider, messages: [{ role: "user", content: "合成资料" }] };
const diary = { ...input, diaryTimeout: DIARY_TIMEOUT };
const frame = (delta: unknown) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
const heartbeat = ': keep-alive\n\ndata: {"choices":[],"usage":{"prompt_tokens":7}}\n\n' +
  frame({ role: "assistant" }) + frame({ content: "  ", reasoning_content: "\n" }) + frame({});

function fixture(t: TestContext, holdHeaders = false) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const llm = new LLM({ info() {}, error() {} } as any);
  const statuses: string[] = [];
  llm.diagnostics = {
    enabled: true, registerSecret() {}, current() {}, run(_context: unknown, fn: () => unknown) { return fn(); },
    event(kind: string, data: { status: string }) { if (kind === "request.end") statuses.push(data.status); },
  } as any;
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let lastSignal!: AbortSignal;
  let ready!: () => void;
  const started = new Promise<void>(resolve => ready = resolve);
  const requests: any[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(init.body as string));
    const signal = init.signal!;
    lastSignal = signal;
    ready();
    if (holdHeaders) return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      stream = controller;
      signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
    } }));
  });
  return {
    llm, requests, statuses, started, get signal() { return lastSignal; },
    async write(data: string) { stream.enqueue(new TextEncoder().encode(data)); await setImmediate(); },
    close() { stream.close(); },
    tick(ms: number) { t.mock.timers.tick(ms); },
  };
}

function timeout(phase: DiaryTimeoutPhase, seconds: number) {
  return (error: unknown) => {
    assert.ok(error instanceof DiaryTimeoutError && error instanceof ModelRequestError);
    assert.equal(error.status, 504);
    assert.equal(error.phase, phase);
    assert.match(error.message, new RegExp(`日记.*超时.*${seconds} 秒`));
    return true;
  };
}

for (const holdHeaders of [true, false]) {
  test(`diary first content deadline includes ${holdHeaders ? "waiting for HTTP headers" : "SSE heartbeats and empty deltas"}`, async t => {
    const f = fixture(t, holdHeaders);
    const pending = assert.rejects(f.llm.chat(diary), timeout("first", 180));
    f.tick(179_999);
    if (!holdHeaders) await f.write(heartbeat);
    assert.equal(f.signal.aborted, false);
    f.tick(1);
    await pending;
    assert.equal(f.signal.aborted, true);
    assert.deepEqual(f.statuses, ["timeout"]);
    assert.equal(f.requests.length, 1);
  });
}

test("diary renews on mapped reasoning and body text, preserving wire options, usage and cleanup", async t => {
  const f = fixture(t);
  const pending = f.llm.chat({ ...diary, provider: { ...provider, reasoning_compatibility: { response_field: "custom.text" } } });
  f.tick(179_999);
  await f.write(frame({ custom: { text: "整理" } }));
  f.tick(119_999);
  await f.write(frame({ content: '{"diary":"' }));
  f.tick(119_999);
  await f.write(frame({ content: '完成"}' }));
  f.tick(119_999);
  const usage = { prompt_tokens: 7, completion_tokens: 5 };
  await f.write(`data: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`);
  f.close();
  assert.deepEqual(await pending, { text: '{"diary":"完成"}', reasoning_content: "整理", toolCalls: [], usage });
  assert.deepEqual(f.requests, [{ temperature: 0.3, model: provider.model, messages: input.messages,
    stream: true, stream_options: { include_usage: true } }]);
  assert.deepEqual(f.statuses, ["completed"]);
  f.tick(1_800_000);
  assert.equal(f.signal.aborted, false);
});

test("diary starts a 120 second idle deadline at the first meaningful delta and ignores subsequent heartbeats", async t => {
  const f = fixture(t);
  const pending = assert.rejects(f.llm.chat(diary), timeout("idle", 120));
  await f.write(frame({ reasoning_content: "正在整理" }));
  f.tick(119_999);
  await f.write(heartbeat);
  assert.equal(f.signal.aborted, false);
  f.tick(1);
  await pending;
  assert.deepEqual(f.statuses, ["timeout"]);
});

test("ongoing diary output cannot extend the 1800 second total deadline", async t => {
  const f = fixture(t);
  const pending = assert.rejects(f.llm.chat(diary), timeout("total", 1800));
  for (let i = 0; i < 17; i++) {
    f.tick(100_000);
    await f.write(frame({ content: "字" }));
  }
  f.tick(99_999);
  assert.equal(f.signal.aborted, false);
  f.tick(1);
  await pending;
  assert.deepEqual(f.statuses, ["timeout"]);
});

test("diary cancellation retains the caller reason before transport and during streaming", async t => {
  const f = fixture(t), reason = Error("caller cancelled");
  await assert.rejects(f.llm.chat({ ...diary, signal: AbortSignal.abort(reason) }), error => error === reason);
  assert.equal(f.requests.length, 0);
  const caller = new AbortController();
  const pending = assert.rejects(f.llm.chat({ ...diary, signal: caller.signal }), error => error === reason);
  await f.write(frame({ content: "片段" }));
  caller.abort(reason);
  await pending;
  f.tick(1_800_000);
  assert.equal(f.signal.reason, reason);
  assert.deepEqual(f.statuses, ["cancelled", "cancelled"]);
});

test("invalid SSE releases both diary timers and retains the original error", async t => {
  const f = fixture(t);
  const pending = assert.rejects(f.llm.chat(diary), /无效的流式数据/);
  await f.write(frame({ content: "片段" }) + "data: ???\n\n");
  await pending;
  f.tick(1_800_000);
  assert.equal(f.signal.aborted, false);
  assert.deepEqual(f.statuses, ["failed"]);
});

test("automatic diary preserves its timeout reason and source without retrying the paid request", async t => {
  const root = await temporaryDirectory("whale-diary-timeout-");
  const memory = new Memory(join(root, "memory"), { info() {}, warn() {}, error() {} } as any);
  t.after(async () => { await memory.queue; });
  await memory.init();
  const id = "timeout";
  await memory.appendEvent({ session: id, type: "message", role: "user", text: "合成原文", ts: new Date().toISOString() });
  const engine = new MemoryEngine(memory), rows = await engine.contextRows(id);
  const f = fixture(t);
  const options = { services: { memoryEngine: engine, llm: f.llm }, id, scope: "session", provider, rows,
    limit: 32000, outputTokens: 1024, retryOnLength: true };
  const pending = writeDiary(options);
  await Promise.race([f.started, pending]);
  assert.equal(f.requests.length, 1);
  f.tick(180_000);
  const result = await pending;
  assert.equal(result.status, "failed");
  assert.match(result.reason!, /日记请求超时.*180 秒/);
  const state = await engine.state(id);
  assert.equal(state.diary_failures?.session.reason, result.reason);
  assert.equal(state.usage.memory.requests, 1);
  assert.equal(state.diaries?.length ?? 0, 0);
  assert.deepEqual(await engine.contextRows(id), rows);
  assert.equal((await writeDiary(options)).status, "paused");
  assert.equal(f.requests.length, 1);
});

test("concurrent ordinary chats keep fixed timeouts, even with a same-named boolean option", async t => {
  const f = fixture(t);
  const deadlines: number[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    deadlines.push(ms);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  });
  const pendingDiary = assert.rejects(f.llm.chat(diary), timeout("first", 180));
  const diarySignal = f.signal;
  for (const seconds of [5, undefined]) {
    const pending = assert.rejects(f.llm.chat({ ...input, provider: { ...provider, timeout_seconds: seconds },
      ...(seconds ? { diaryTimeout: true } : {}) }), (error: unknown) =>
      error instanceof ModelRequestError && !(error instanceof DiaryTimeoutError) && error.status === 504 &&
      error.message.includes(`模型请求超时（${seconds ?? 120} 秒）`));
    f.tick((seconds ?? 120) * 1000 - 1);
    await f.write(frame({ content: "字" }));
    f.tick(1);
    await pending;
  }
  assert.deepEqual(deadlines, [5000, 120000]);
  assert.equal(diarySignal.aborted, false);
  f.tick(55_000);
  await pendingDiary;
  assert.deepEqual(f.statuses, ["timeout", "timeout", "timeout"]);
});
