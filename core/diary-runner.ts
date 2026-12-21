/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { createHash } from "node:crypto";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { estimateTokens, remainingMemoryTokens, type MemoryEngine } from "./memory-engine.ts";
import { planDiaryBatch, writeDiary, type DiaryContext } from "./memory-diary.ts";
import type { DiaryJob } from "./memory-diary-state.ts";
import { historyEntries } from "./context-material.ts";
import { renderHistory, type HistoryFormat } from "./provenance.ts";
import type { ContextPolicy } from "./session-context.ts";

type Snapshot = {
  diary: DiaryContext; scope: string; zone: string; reference: HistoryFormat;
  policy: ContextPolicy; state: Awaited<ReturnType<MemoryEngine["state"]>>;
  provider: any; limit: number | null; total: number; reserve: number; fixed: number;
  historyCost?: (local: number) => number;
};
export const diaryConnection = (provider: any) => createHash("sha256").update(JSON.stringify([
  provider.id, provider.base_url, provider.model_id, provider.model,
])).digest("hex");
const today = () => new Date().toISOString().slice(0, 10);

/** One bounded source range per session. No chat queue lock is held during generation. */
export class DiaryRunner {
  private active = new Map<string, { controller: AbortController; done: Promise<void>; budgetChanged?: boolean }>();
  private timers = new Map<string, { timer: ReturnType<typeof setTimeout>; persona: string }>();
  private closed = false;
  private services: any;
  private measure: (id: string, job: DiaryJob, signal: AbortSignal) => Promise<Snapshot>;
  private unavailable: (id: string) => boolean;
  constructor(services: any, measure: DiaryRunner["measure"], unavailable: DiaryRunner["unavailable"]) {
    this.services = services;
    this.measure = measure;
    this.unavailable = unavailable;
  }
  busy(id?: string) { return id === undefined ? this.active.size > 0 : this.active.has(id); }
  waitingForBudget(persona: string) {
    for (const job of this.timers.values()) if (job.persona === persona) return true;
    return false;
  }
  wait(id: string) { return this.active.get(id)?.done ?? Promise.resolve(); }
  private unschedule(id: string) {
    clearTimeout(this.timers.get(id)?.timer);
    this.timers.delete(id);
  }
  async cancel(id: string) {
    this.unschedule(id);
    const item = this.active.get(id);
    item?.controller.abort();
    await item?.done;
    this.unschedule(id);
  }
  stop() {
    this.closed = true;
    for (const id of this.timers.keys()) this.unschedule(id);
    for (const item of this.active.values()) item.controller.abort();
  }
  async drain() { await Promise.allSettled([...this.active.values()].map(item => item.done)); }

  /** Only a trigger supplies a new range. Recovery can continue an existing job only. */
  start(id: string, trigger?: DiaryJob, budgetChanged = false) {
    if (this.closed || this.unavailable(id)) return;
    const current = this.active.get(id);
    if (current) {
      if (budgetChanged) current.budgetChanged = true;
      return;
    }
    this.unschedule(id);
    const controller = new AbortController();
    const done = Promise.resolve().then(() => this.run(id, controller.signal, trigger, budgetChanged))
      .catch(() => {
        if (!controller.signal.aborted)
          this.services.logger.warn("后台日记整理中断，原文保留，请检查会话的日记状态");
      }).finally(() => {
        const refresh = this.active.get(id)?.budgetChanged;
        this.active.delete(id);
        if (refresh && !controller.signal.aborted && this.timers.has(id)) this.start(id, undefined, true);
      });
    this.active.set(id, { controller, done });
  }
  private schedule(id: string, persona: string) {
    if (this.closed) return;
    this.unschedule(id);
    const next = new Date();
    next.setUTCHours(24, 0, 1, 0);
    const timer = setTimeout(() => {
      this.timers.delete(id);
      this.start(id);
    }, Math.max(1000, next.getTime() - Date.now())).unref();
    this.timers.set(id, { timer, persona });
  }

  private async run(id: string, signal: AbortSignal, trigger?: DiaryJob, budgetChanged = false) {
    const engine: MemoryEngine = this.services.memoryEngine;
    const state = await engine.state(id);
    const pending = state.diary_job;
    const existing = pending && !state.diary_failures?.[pending.scope] ? pending : trigger;
    if (!existing || state.diary_failures?.[existing.scope]) return;
    let job: DiaryJob = existing;
    signal.throwIfAborted();
    if (job.phase === "sending") {
      await engine.pauseDiary(id, job.scope, "上次日记请求结果未确认，未自动重发。请核对用量后恢复。");
      return;
    }
    if (!budgetChanged && job.phase === "budget" && job.waitDay === today()) {
      this.schedule(id, job.persona);
      return;
    }
    if (existing !== pending) await engine.saveDiaryJob(id, job);
    const waitForBudget = async (current: DiaryJob) => {
      await engine.saveDiaryJob(id, { ...current, phase: "budget", waitDay: today() });
      this.schedule(id, current.persona);
    };
    try {
      for (;;) {
        signal.throwIfAborted();
        const snapshot = await this.measure(id, job, signal);
        signal.throwIfAborted();
        const { policy, scope, diary, provider, total, limit, fixed, reference, zone, reserve } = snapshot;
        if (!policy.diary_enabled || !policy.history_enabled || job.scope !== scope) {
          await engine.saveDiaryJob(id);
          return;
        }
        if (diary.paused) return;
        if (!limit || job.connection !== diaryConnection(provider)) {
          await engine.pauseDiary(id, scope, "日记使用的模型已切换或容量未知，请核对设置后恢复。");
          return;
        }
        const target = limit * policy.compression_target_percent! / 100;
        if (total <= target) {
          await engine.saveDiaryJob(id);
          return;
        }
        // New arrivals count towards occupancy but never extend this job's input.
        const end = diary.remaining.findIndex(row => row.id === job.tail);
        if (fixed >= target || end < 0) {
          await engine.pauseDiary(id, scope, "已有日记、固定内容或新消息使本次目标无法达到。请提高目标比例或调整容量后恢复。");
          return;
        }
        const available = remainingMemoryTokens(snapshot.state);
        const batch = planDiaryBatch({ rows: diary.remaining.slice(0, end + 1), scope,
          timezone: zone, provider, limit, requestBudget: Math.max(1, limit - reserve),
          remaining: available, reduction: total - target, reasoningLanguage: provider.reasoning_language,
          maxInputTokens: job.maxInputTokens,
          cost: rows => {
            const local = estimateTokens(JSON.stringify(renderHistory(historyEntries(rows, reference), zone, reference)));
            return snapshot.historyCost?.(local) ?? local;
          } });
        if (!batch.rows.length) {
          if (batch.budgetLimited) await waitForBudget(job);
          else await engine.pauseDiary(id, scope, batch.reason ?? "没有可安全整理的完整对话。");
          return;
        }
        const next: DiaryJob = { ...job, phase: "ready", waitDay: undefined };
        const result = await writeDiary({ services: this.services, id, scope, rows: batch.rows,
          provider, limit, outputTokens: batch.outputTokens, signal, timezone: zone,
          historyTailId: job.tail, retryOnLength: policy.diary_retry_on_length && !job.maxInputTokens, job: next,
          // A long generation may outlive changes to the retry switch or model.
          retryAllowed: async () => {
            const latest = await this.measure(id, job, signal);
            return latest.policy.diary_enabled === true && latest.policy.history_enabled &&
              latest.policy.diary_retry_on_length === true && latest.scope === job.scope &&
              latest.limit === limit && diaryConnection(latest.provider) === job.connection &&
              latest.total > limit * latest.policy.compression_target_percent! / 100;
          } });
        if (signal.aborted) return;
        if (result.status === "budget") await waitForBudget(next);
        if (result.status === "capacity") await engine.pauseDiary(id, scope, result.reason!);
        if (result.status !== "written") return;
        // A commit removes at least one original ID from this finite prefix.
        const saved = (await engine.state(id)).diary_job;
        if (!saved) return;
        job = saved;
        await yieldTurn();
      }
    } catch (error) {
      if (!signal.aborted) await engine.pauseDiary(id, job.scope, "日记整理未完成，原文保留，请检查模型和会话设置后恢复。");
      throw error;
    }
  }
}
