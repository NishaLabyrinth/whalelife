/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import type { InferencePerformance } from "./plugin-api.ts";
import { cacheUsage } from "./model-usage.ts";

const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const ms = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
    ? (value < 0.001 ? value : Math.round(value * 1000) / 1000) : null;

// Keep only these counters at logging and display boundaries, even for synthetic
// providers. No opaque usage/timings objects, strings, arrays or request bodies.
export function performanceSnapshot(value: unknown): InferencePerformance | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const raw = value as Partial<InferencePerformance>;
  const input = count(raw.input_tokens), total = ms(raw.total_ms);
  const bounded = (value: unknown) => {
    const n = count(value);
    return input !== null && n !== null && n > input ? null : n;
  };
  const first = ms(raw.first_text_ms);
  return {
    input_tokens: input, cached_tokens: bounded(raw.cached_tokens),
    reused_tokens: bounded(raw.reused_tokens), processed_tokens: bounded(raw.processed_tokens),
    prefill_ms: ms(raw.prefill_ms),
    first_text_ms: first !== null && total !== null && first > total ? null : first,
    total_ms: total,
  };
}

/** Local, per-HTTP-request observer. Snapshots may arrive in separate SSE events. */
export class InferenceMeter {
  private start: number;
  private first: number | null = null;
  private input: number | null = null;
  private cached: number | null | undefined;
  private hit: number | null | undefined;
  private miss: number | null | undefined;
  private reused: number | null = null;
  private processed: number | null = null;
  private prefill: number | null = null;

  constructor(start: number) { this.start = start; }

  observe(event: any, now = performance.now()) {
    const content = event?.choices?.[0]?.delta?.content;
    if (this.first === null && typeof content === "string" && content.trim())
      this.first = now - this.start;
    const usage = event?.usage, timing = event?.timings;
    if (usage?.prompt_tokens !== undefined) {
      const next = count(usage.prompt_tokens);
      // Some streams replace a placeholder snapshot. Never rebase its hit
      // counters on a new denominator. Still accept cache before first input.
      if (next === null || (this.input !== null && next !== this.input))
        this.cached = this.hit = this.miss = undefined;
      this.input = next;
    }
    if (usage?.prompt_tokens_details?.cached_tokens !== undefined)
      this.cached = count(usage.prompt_tokens_details.cached_tokens);
    if (usage?.prompt_cache_hit_tokens !== undefined) this.hit = count(usage.prompt_cache_hit_tokens);
    if (usage?.prompt_cache_miss_tokens !== undefined) this.miss = count(usage.prompt_cache_miss_tokens);
    if (timing?.cache_n !== undefined) this.reused = count(timing.cache_n);
    if (timing?.prompt_n !== undefined) this.processed = count(timing.prompt_n);
    if (timing?.prompt_ms !== undefined) this.prefill = ms(timing.prompt_ms);
  }

  finish(now = performance.now()): InferencePerformance {
    const cache = cacheUsage({ prompt_tokens: this.input, prompt_tokens_details: { cached_tokens: this.cached },
      prompt_cache_hit_tokens: this.hit, prompt_cache_miss_tokens: this.miss });
    // A provider's cache miss counter is not an engine prefill measurement.
    return performanceSnapshot({ input_tokens: this.input, cached_tokens: cache.hit_tokens,
      reused_tokens: this.reused, processed_tokens: this.processed, prefill_ms: this.prefill,
      first_text_ms: this.first, total_ms: now - this.start })!;
  }
}
