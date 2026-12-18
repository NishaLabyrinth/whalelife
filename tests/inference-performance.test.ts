/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { boot } from "../core/index.ts";
import { InferenceMeter, performanceSnapshot } from "../core/inference-performance.ts";
import { LLM } from "../core/llm.ts";
import { logUsage } from "../core/model-http.ts";
import { modelUsageDetails } from "../core/model-usage.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const provider = { id: "synthetic", base_url: "https://unused.invalid/v1", model: "test", protocol: "openai-compatible" };
const input = { provider, messages: [{ role: "user", content: "PRIVATE_INPUT" }] };
const chunk = (delta: any) => ({ choices: [{ delta }] });
const sse = (...events: any[]) => {
  const bytes = new TextEncoder().encode(events.map(row => "data: " + JSON.stringify(row) + "\r\n\r\n").join("") + "data: [DONE]\n\n");
  return new Response(new ReadableStream({ start(c) {
    for (let offset = 0; offset < bytes.length; offset += 13) c.enqueue(bytes.slice(offset, offset + 13));
    c.close();
  } }), { headers: { "content-type": "text/event-stream" } });
};

test("first formal text excludes metadata, reasoning, tool deltas and whitespace; measurements do not add snapshots", () => {
  const meter = new InferenceMeter(100);
  meter.observe(chunk({ role: "assistant" }), 103);
  meter.observe(chunk({ reasoning_content: "private", content: "\n " }), 104);
  meter.observe(chunk({ tool_calls: [{ id: "call" }] }), 105);
  meter.observe({ timings: { prompt_n: 20, prompt_ms: 4 } }, 108);
  meter.observe({ timings: { cache_n: 35120 }, usage: { prompt_tokens_details: { cached_tokens: 35120 } } }, 109);
  meter.observe(chunk({ content: "14" }), 192);
  meter.observe(chunk({ content: "!" }), 200);
  meter.observe({ usage: { prompt_tokens: 35146 }, timings: { prompt_n: 26, prompt_ms: 76 } }, 201);
  assert.deepEqual(meter.finish(208), { input_tokens: 35146, cached_tokens: 35120, reused_tokens: 35120,
    processed_tokens: 26, prefill_ms: 76, first_text_ms: 92, total_ms: 108 });
});

test("cache accounting never manufactures engine counters or replaces missing reports with zeros", () => {
  const meter = new InferenceMeter(200);
  meter.observe({ usage: { prompt_tokens: 100, prompt_cache_miss_tokens: 100 } }, 201);
  assert.deepEqual(meter.finish(204), { input_tokens: 100, cached_tokens: 0, reused_tokens: null,
    processed_tokens: null, prefill_ms: null, first_text_ms: null, total_ms: 4 });
  const engine = new InferenceMeter(100);
  engine.observe({ timings: { cache_n: 0, prompt_n: 0, prompt_ms: 0 } }, 100);
  assert.deepEqual(engine.finish(100), { input_tokens: null, cached_tokens: null, reused_tokens: 0,
    processed_tokens: 0, prefill_ms: 0, first_text_ms: null, total_ms: 0 });
  const bad = new InferenceMeter(0);
  bad.observe({ usage: { prompt_tokens: 20, prompt_cache_hit_tokens: 16, prompt_tokens_details: { cached_tokens: 5 } },
    timings: { cache_n: 21, prompt_n: 2.5, prompt_ms: -3 } });
  assert.deepEqual(bad.finish(7), { input_tokens: 20, cached_tokens: null, reused_tokens: null,
    processed_tokens: null, prefill_ms: null, first_text_ms: null, total_ms: 7 });
  const dirty = performanceSnapshot({ input_tokens: "PRIVATE", cached_tokens: Infinity, prefill_ms: NaN,
    processed_tokens: 2 ** 53, total_ms: 4, first_text_ms: 5, extra: "PRIVATE" });
  assert.deepEqual(dirty, { input_tokens: null, cached_tokens: null, reused_tokens: null, processed_tokens: null,
    prefill_ms: null, first_text_ms: null, total_ms: 4 });
});

test("replacement input snapshots cannot inherit earlier cache counters", () => {
  for (const initial of [
    { prompt_tokens: 0, prompt_tokens_details: { cached_tokens: 0 } },
    { prompt_tokens: 100, prompt_cache_hit_tokens: 40, prompt_cache_miss_tokens: 60 },
  ]) {
    const meter = new InferenceMeter(0);
    meter.observe({ usage: initial });
    meter.observe({ usage: { prompt_tokens: 200, completion_tokens: 6 }, timings: { prompt_ms: 0.0004 } });
    assert.equal(meter.finish().cached_tokens, null);
    assert.equal(meter.finish().prefill_ms, 0.0004);
    meter.observe({ usage: { prompt_tokens: 250, prompt_cache_hit_tokens: 180 } });
    meter.observe({ usage: { prompt_tokens: 250 } });
    assert.equal(meter.finish().cached_tokens, 180);
  }
});

test("archive filtering preserves unknowns and valid cache advice including implicit currencies", () => {
  const connection = { base_url: "https://api.mirarouter.com/v1" };
  for (const usage of [
    { prompt_tokens: 100, prompt_cache_hit_tokens: 40, prompt_cache_miss_tokens: -1, cost: 1, cost_currency: "PRIVATE" },
    { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 10 }, prompt_cache_hit_tokens: 20, cost: 1, currency: null },
    { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 40 }, prompt_cache_miss_tokens: 60, cost: 0.1 },
    { prompt_tokens: 100, prompt_cache_hit_tokens: 0, cost: 0, currency: "CNY" },
  ]) {
    const logged = logUsage({ ...usage, extra: "PRIVATE" });
    assert.doesNotMatch(JSON.stringify(logged), /PRIVATE/);
    assert.deepEqual(modelUsageDetails(logged, connection), modelUsageDetails(usage, connection));
  }
});

test("numeric performance is opt-in for direct callers and never changes the transmitted request or raw billing", async t => {
  const logs: any[] = [], bodies: string[] = [];
  const llm = new LLM({ info: (...values: any[]) => logs.push(values), error: assert.fail } as any);
  const lastUsage = { completion_tokens: 2, untrusted: "PRIVATE_USAGE" };
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    bodies.push(String(init.body));
    return sse({ usage: { prompt_tokens: 30, prompt_tokens_details: { cached_tokens: 15 } } },
      chunk({ reasoning_content: "PRIVATE_THOUGHT" }), chunk({ content: "PRIVATE_ANSWER" }),
      { choices: [], timings: { cache_n: 16, prompt_n: 14, prompt_ms: 2.125, notes: "PRIVATE_TIMING" } },
      { choices: [], usage: lastUsage });
  });
  const ordinary = await llm.chat(input);
  const observed = await llm.chat({ ...input, includePerformance: true });
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0], bodies[1]);
  assert.doesNotMatch(bodies[0], /includePerformance|timings/);
  assert.equal(Object.hasOwn(ordinary, "performance"), false);
  const { performance: metrics, ...original } = observed;
  assert.deepEqual(original, ordinary);
  assert.deepEqual(observed.usage, lastUsage);
  assert.equal(metrics?.cached_tokens, 15);
  assert.equal(metrics?.reused_tokens, 16);
  assert.equal(metrics?.processed_tokens, 14);
  assert.equal(metrics?.prefill_ms, 2.125);
  assert.ok(metrics?.first_text_ms != null && metrics.total_ms != null && metrics.first_text_ms <= metrics.total_ms);
  assert.doesNotMatch(JSON.stringify([logs, metrics]), /PRIVATE_/);
});

test("a tool-only HTTP call and final reply keep independent measurements outside memory and billing", async t => {
  const root = await temporaryDirectory("whale-inference-performance-");
  await mkdir(join(root, "config"));
  await writeFile(join(root, "config/config.json"), JSON.stringify({
    web: { port: 0, open_browser_on_start: false }, memory: { root: "memory" },
    providers: [{ id: provider.id, base_url: provider.base_url, api_key: "synthetic-never-send" }],
    models: [{ id: "chat", provider: provider.id, model: provider.model, type: "chat", enabled: true, context_window: 32000 }],
    model_bindings: { chat: "chat" }, personas: { a: { name: "合成", file: "a.md", permission: "full" } },
    channels: { web: { persona: "a", permission: "full" } },
  }));
  const app = await boot(root);
  t.after(() => app.close());
  const id = await app.sessions.current();
  let calls = 0, actions = 0;
  const payloads: string[] = [];
  app.tools.register({ name: "synthetic_lookup", description: "lookup", schema: {}, danger: "safe",
    run() { actions++; return { ok: true }; } });
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(String(url), provider.base_url + "/chat/completions");
    payloads.push(String(init.body));
    switch (++calls) {
      case 1: return sse(chunk({ tool_calls: [{ index: 0, id: "one", function: { name: "synthetic_lookup", arguments: "{}" } }] }),
        { usage: { prompt_tokens: 50, completion_tokens: 10 }, timings: { prompt_n: 50, cache_n: 0, prompt_ms: 34 } });
      case 2: return sse(chunk({ content: "查询完成" }), { timings: { cache_n: 48, prompt_n: 11, prompt_ms: 3 } },
        { usage: { prompt_tokens: 59, completion_tokens: 4, private_extra: "PRIVATE_USAGE" } });
      default: return sse(chunk({ content: "继续" }));
    }
  });
  assert.equal(await app.sessions.chat(id, "合成测试", () => {}), "查询完成");
  assert.equal(actions, 1);
  assert.equal(calls, 2);
  const state = await app.sessions.contextStatus(id);
  assert.equal(state.performance?.reused_tokens, 48);
  assert.equal(state.performance?.processed_tokens, 11);
  assert.equal(state.usage?.input_tokens, 59);
  assert.equal(state.usage?.cache.hit_tokens, null);
  const list = await app.executionArchive.inspect(id);
  const page: any = await app.executionArchive.inspect(id, { execution_id: list.executions[0].execution_id, limit: 10 });
  const records = page.entries.filter((row: any) => row.kind === "model_result");
  assert.equal(records.length, 2);
  assert.deepEqual(records.map((r: any) => r.data.performance.reused_tokens), [0, 48]);
  assert.equal(records[0].data.performance.first_text_ms, null);
  assert.equal(records[1].data.performance.prefill_ms, 3);
  assert.doesNotMatch(JSON.stringify(records), /PRIVATE_USAGE/);
  await app.sessions.chat(id, "下一句", () => {});
  const latest = await app.sessions.contextStatus(id);
  assert.equal(latest.usage, null);
  assert.equal(latest.performance?.reused_tokens, null);
  assert.ok(latest.performance?.first_text_ms != null);
  assert.equal(actions, 1);
  assert.equal(calls, 3);
  const rows = await app.memory.readSession(id);
  assert.doesNotMatch(JSON.stringify([rows, payloads]), /first_text_ms|reused_tokens|prefill_ms|processed_tokens|includePerformance|PRIVATE_USAGE/);
  await writeFile(join(root, "a.md"), "人格修订");
  assert.equal((await app.sessions.contextStatus(id)).performance, undefined);
});
