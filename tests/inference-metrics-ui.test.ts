/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

const { renderContextMeter } = await import(new URL("../core/ui/context.js", import.meta.url).href);
const previous = {
  model: { name: "synthetic", context_window: 100_000 },
  usage: {
    input_tokens: 35_146, output_tokens: 10, used_tokens: 35_156, measured_at: "2026-12-18T01:23:00Z",
    cache: { hit_tokens: 30000, miss_tokens: 5146, hit_percent: 85.36 },
    reported_cost: { amount: 0.01, currency: "CNY" },
  },
};
const performance = {
  input_tokens: 35146, cached_tokens: 30000, reused_tokens: 35120, processed_tokens: 26,
  prefill_ms: 76.25, first_text_ms: 92, total_ms: 1478,
};
const details = (html: string) => html.match(/<details class="inference-metrics">([\s\S]*?)<\/details>/)?.[1] || "";

test("inference details are opt-in to view and separate engine measurements from cache billing", () => {
  const html = renderContextMeter({ ...previous, performance });
  const info = details(html);
  assert.match(info, /<summary>最近一次请求的性能诊断<\/summary>/);
  assert.match(info, /接口输入.*35,146 tokens/s);
  assert.match(info, /接口缓存命中.*30,000 tokens/s);
  assert.match(info, /后端实际复用.*35,120 tokens/s);
  assert.match(info, /后端重新处理.*26 tokens/s);
  assert.match(info, /输入预处理.*76\.25 ms/s);
  assert.match(info, /首段正文.*92 ms/s);
  assert.match(info, /请求总耗时.*1,478 ms/s);
  assert.match(info, /不含.*思考.*工具/);
  assert.match(info, /仅.*单次.*请求/);
  assert.doesNotMatch(info, /<dd>5,146 tokens<\/dd>/);
  assert.match(html, /85\.36%/);
  assert.match(html, /0\.01 CNY/);
});

test("chat mode only extends the tooltip and preserves cache, cost, navigation and one-line layout", () => {
  const old = renderContextMeter(previous, true);
  const current = renderContextMeter({ ...previous, performance }, true);
  const withoutTitle = (html: string) => html.replace(/title="[^"]*"/, "");
  assert.equal(withoutTitle(current), withoutTitle(old));
  assert.match(current, /title="[^"]*后端实际复用 35,120 tokens[^"]*后端重新处理 26 tokens/);
  assert.match(current, /输入预处理 76\.25 ms.*首段正文 92 ms.*请求总耗时 1,478 ms/);
  assert.doesNotMatch(current, /<details|<br|<p>|<dl>/);
});

test("zero is a measurement and missing engine counts cannot be inferred from cached or missed usage", () => {
  const value = { ...previous, performance: {
    input_tokens: 35146, cached_tokens: 30000, prefill_ms: 0, first_text_ms: null, total_ms: 14028.9,
  } };
  const info = details(renderContextMeter(value));
  assert.match(info, /后端实际复用<\/dt><dd>未报告/);
  assert.match(info, /后端重新处理<\/dt><dd>未报告/);
  assert.match(info, /输入预处理<\/dt><dd>0 ms/);
  assert.match(info, /首段正文<\/dt><dd>未报告/);
  const timingOnly = renderContextMeter({ performance: { reused_tokens: 0, processed_tokens: 0, total_ms: 40 } });
  assert.match(timingOnly, /未提供完整.*用量/);
  assert.match(details(timingOnly), /后端实际复用<\/dt><dd>0 tokens/);
  assert.doesNotMatch(timingOnly, /尚无此模型|undefined|NaN/);
});

test("split SSE usage can fill a missing API cache display without inferring engine work or changing costs", () => {
  const usage = { ...previous.usage, cache: { hit_tokens: null, miss_tokens: null, hit_percent: null } };
  const value = { usage, performance: { input_tokens: 35146, cached_tokens: 35120 } };
  const html = renderContextMeter(value);
  assert.match(html, /命中 35,120 tokens；未命中 26 tokens；命中率 99\.93%/);
  assert.match(details(html), /后端重新处理<\/dt><dd>未报告/);
  assert.match(renderContextMeter(value, true), /缓存 99\.93% · 本次回传 0\.01 CNY/);
  assert.equal(usage.cache.hit_tokens, null);
  value.performance.cached_tokens = 0;
  assert.match(renderContextMeter(value, true), /缓存 0%/);
  assert.match(renderContextMeter({ ...previous, performance: value.performance }, true), /缓存 85\.36%/);
  value.performance.input_tokens = 100;
  assert.match(renderContextMeter(value, true), /缓存未报告/);
  assert.match(renderContextMeter({ performance: { reused_tokens: 30, processed_tokens: 10 } }, true), /缓存未报告/);
  assert.match(renderContextMeter({ performance: { input_tokens: 5, cached_tokens: 10 } }, true), /缓存未报告/);
});

test("legacy responses and malformed or untrusted metrics never add text or unvalidated markup", () => {
  for (const compact of [true, false]) {
    const old = renderContextMeter(previous, compact);
    assert.doesNotMatch(old, /性能诊断|首段正文/);
    for (const missing of [null, undefined, [], "PRIVATE"])
      assert.equal(renderContextMeter({ ...previous, performance: missing }, compact), old);
    const unsafe = renderContextMeter({ ...previous, performance: {
      input_tokens: -1, cached_tokens: "12345", reused_tokens: 1.5, processed_tokens: Number.MAX_SAFE_INTEGER + 1,
      prefill_ms: NaN, first_text_ms: Infinity, total_ms: '"><img src=x>', content: "PRIVATE",
    } }, compact);
    assert.doesNotMatch(unsafe, /PRIVATE|12345|1\.5 tokens|<img|src=x|NaN|Infinity|-1 tokens/);
    assert.match(unsafe, /未报告/);
  }
});
