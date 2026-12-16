/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// Plugin chat options pass through the runtime. A serializable flag must never opt callers in.
export const DIARY_TIMEOUT = Symbol("automatic diary");
export const DIARY_TIMEOUT_SECONDS = { first: 180, idle: 120, total: 1800 } as const;
export type DiaryTimeoutPhase = keyof typeof DIARY_TIMEOUT_SECONDS;

/** One request owns both deadlines. Only the timer for meaningful output is renewable. */
export function startDiaryTimeout(error: (phase: DiaryTimeoutPhase) => Error) {
  const controller = new AbortController();
  const schedule = (phase: DiaryTimeoutPhase) =>
    setTimeout(() => controller.abort(error(phase)), DIARY_TIMEOUT_SECONDS[phase] * 1000).unref();
  const total = schedule("total");
  let activity = schedule("first");
  return {
    signal: controller.signal,
    progress() {
      clearTimeout(activity);
      activity = schedule("idle");
    },
    dispose() {
      clearTimeout(activity);
      clearTimeout(total);
    },
  };
}
