/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { createHash } from "node:crypto";
import { historyEntries } from "./context-material.ts";
import { renderHistory, type HistoryFormat } from "./provenance.ts";
import { estimateTokens } from "./memory-engine.ts";
import type { DiaryContext } from "./memory-diary.ts";

/** Only counts and digests. Never persist the wire prompt, tools or connection secrets. */
export type ContextSample = {
  version: 1; key: string; count: number; history: string; diaries: string;
  estimated: number; input: number;
};
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const historyHash = (rows: any[], format: HistoryFormat) =>
  digest(historyEntries(rows, format).map((entry, i) => [rows[i].id, entry]));
const diaryHash = (diary: DiaryContext) =>
  digest(diary.entries.map(entry => [entry.id, entry.source_revision, entry.text]));

export function calibrationKey(provider: any, persona: string, scope: string, zone: string,
    layout: string, reference: HistoryFormat, tools: any[]) {
  return digest([provider.id, provider.base_url, provider.protocol, provider.model_id, provider.model,
    provider.reasoning_language, provider.reasoning_compatibility, persona, scope, zone, layout, reference,
    [...tools].sort((a, b) => String(a.function?.name).localeCompare(String(b.function?.name)))]);
}

// Some gateways report only a cached delta or zero. Such a counter must not
// make a long history effectively free or trigger paid work on a tiny prompt.
function usable(input: number, estimated: number) {
  return Number.isSafeInteger(input) && input > 0 && Number.isSafeInteger(estimated) && estimated > 0 &&
    input >= estimated / 5 && input <= estimated * 3;
}
export function captureSample(key: string, history: any[], user: any, diary: DiaryContext,
    estimated: number, input: number, format: HistoryFormat = false): ContextSample | undefined {
  if (!usable(input, estimated)) return;
  const rows = [...history, user];
  return { version: 1, key, count: rows.length, history: historyHash(rows, format), diaries: diaryHash(diary), estimated, input };
}

/** Reprice only the portion seen by this model. Positive deltas, tool results,
 * future replies and the output reserve never inherit a discount. */
export function contextCalibration(key: string, rows: any[], diary: DiaryContext, zone: string, reference: HistoryFormat) {
  // A plugin's temporary input can leave a visible reply, but its prompt never represented ordinary history.
  const last = rows.findLast(row => row.role === "assistant" && !row.delivery_id && !row.context_scope &&
    !row.transient && !row.context_sample_excluded);
  const sample: ContextSample | undefined = last?.context_sample;
  if (!sample || sample.version !== 1 || sample.key !== key || !usable(sample.input, sample.estimated) ||
      !Number.isSafeInteger(sample.count) || sample.count < 1 || sample.count >= rows.length ||
      typeof sample.diaries !== "string" || historyHash(rows.slice(0, sample.count), reference) !== sample.history) return;
  const ratio = sample.input / sample.estimated;
  // Only diary planning or a change in the diary needs the cost of the
  // surviving, measured rows. Compute it once, not for every candidate batch.
  let measuredHistory: number | undefined;
  const historyLimit = () => {
    if (measuredHistory !== undefined) return measuredHistory;
    const ids = new Set(rows.slice(0, sample.count).map(row => row.id));
    const remaining = diary.remaining.filter(row => ids.has(row.id));
    measuredHistory = remaining.length ? Math.min(sample.estimated,
      estimateTokens(JSON.stringify(renderHistory(historyEntries(remaining, reference), zone, reference)))) : 0;
    return measuredHistory;
  };
  const reusable = sample.diaries === diaryHash(diary) ? sample.estimated : historyLimit();
  if (!reusable) return;
  const adjusted = (local: number, limit: number) =>
    Math.max(1, local + Math.round(Math.min(limit, local) * (ratio - 1)));
  return {
    sample,
    input: (local: number) => adjusted(local, reusable),
    history: (local: number) => adjusted(local, historyLimit()),
  };
}
