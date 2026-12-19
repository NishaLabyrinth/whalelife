/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
/** Keep provider-controlled text out of the execution archive and channel receipts. */
export function finishLabel(value: unknown): string {
  switch (value) {
    case "stop": case "tool_calls": case "length": case "content_filter":
    case "insufficient_system_resource": case "aborted": return value;
    case undefined: case null: return "missing";
    default: return "unknown";
  }
}

type Call = { id: string; name: string; arguments: string };
type Completion = { reason: string; args: unknown[] | null; legacyTrailer?: boolean };

/** Per request, scoped to host tool dispatch. Direct plugin LLM calls keep their own policy. */
export class ToolStreamGuard {
  private failure?: string;
  private trailer?: boolean;
  private finished = false;
  private malformed = false;
  private sawTools = false;

  observe(frame: any, afterDone: boolean, native: boolean) {
    const choices = frame?.choices;
    // Native Claude releases its buffered tools at message_stop, after stop_reason.
    const hasTools = !!choices?.[0]?.delta?.tool_calls?.length;
    this.sawTools ||= hasTools;
    if ((afterDone && this.sawTools) || (!native && this.finished && hasTools))
      this.malformed = true;
    // The compatibility trailer is separate from the last call, immediately before
    // [DONE]. Some servers omit choices entirely on their final usage snapshot.
    const usage = frame?.usage;
    this.trailer = (Array.isArray(choices) && choices.length === 0) ||
      (choices === undefined && Number.isSafeInteger(usage?.completion_tokens) && usage.completion_tokens >= 0);
    const reason = finishLabel(choices?.[0]?.finish_reason);
    if (reason !== "missing") this.finished = true;
    if (reason !== "missing" && reason !== "tool_calls" && reason !== "stop")
      this.failure ??= reason; // A later stop must not erase a truncation or refusal.
  }

  invalidate() { this.malformed = true; }

  inspect(reply: { finish_reason?: string; toolCalls: Call[] }): Completion {
    const reason = this.failure ?? finishLabel(reply.finish_reason);
    const calls = reply.toolCalls;
    if (!calls.length) return { reason, args: reason === "tool_calls" || this.malformed ? null : [] };
    // Validate the entire batch before the first tool, including a generic stop.
    // Non-streaming, already assembled replies have no SSE trailer to check.
    const compatible = reason === "tool_calls" || reason === "stop" || (reason === "missing" && this.trailer !== false);
    if (!compatible || this.malformed) return { reason, args: null };
    const ids = new Set<string>();
    const args: unknown[] = [];
    for (const call of calls) {
      if (typeof call.id !== "string" || !call.id.trim() || ids.has(call.id) ||
          typeof call.name !== "string" || !call.name.trim() || typeof call.arguments !== "string")
        return { reason, args: null };
      ids.add(call.id);
      try {
        const value = JSON.parse(call.arguments);
        if (reason === "missing" && (!value || typeof value !== "object" || Array.isArray(value)))
          return { reason, args: null };
        args.push(value);
      } catch { return { reason, args: null }; }
    }
    return { reason, args, legacyTrailer: reason === "missing" && this.trailer === true };
  }
}

export const incompleteToolMessage = "模型返回的工具调用不完整或结束状态异常，未执行本批工具。可在执行档案中查看结束原因和先前操作的回执。";

const reasons = {
  output_limit: "模型达到本次输出或上下文上限，未生成正文；请检查输出上限和上下文容量",
  content_filtered: "模型服务过滤了本次回复，未返回正文",
  service_unavailable: "模型服务报告资源不足，未生成正文",
  generation_aborted: "模型服务中止了本次生成，未返回正文",
  reasoning_only: "模型仅返回思考内容，未生成正文；请检查输出上限及接口兼容性",
  empty: "模型未返回最终回复，正文为空；请检查模型服务的返回结果",
} as const;
export type EmptyResponseReason = keyof typeof reasons;

/** Safe fixed diagnostics only: never retain provider text, thoughts or request bodies. */
export class EmptyModelResponseError extends Error {
  readonly reason: EmptyResponseReason;
  constructor(finishReason: unknown, hasReasoning = false) {
    const reason = finishReason === "length" ? "output_limit"
      : finishReason === "content_filter" ? "content_filtered"
      : finishReason === "insufficient_system_resource" ? "service_unavailable"
      : finishReason === "aborted" ? "generation_aborted"
      : hasReasoning ? "reasoning_only" : "empty";
    super(reasons[reason] + "。本轮未自动重试，已执行的工具动作请核对回执。");
    this.name = "EmptyModelResponseError";
    this.reason = reason;
  }
}
