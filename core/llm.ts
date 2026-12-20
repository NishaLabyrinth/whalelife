/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import type { Logger } from "./logger.ts";
import type { ModelTool } from "./plugin-api.ts";
import { InferenceMeter } from "./inference-performance.ts";
import { finishLabel, type ToolStreamGuard } from "./model-response-error.ts";
import type { RegisteredToolOrder } from "./tool-order.ts";
import {
  isOfficialGemini,
  ModelConfigError,
  modelConfigurationError,
  validateModelParameters,
} from "./model-config.ts";
import { isOfficialClaude } from "./claude-compat.ts";
import { CLAUDE_CUSTOM_CACHE_CONTROL_ERROR, claudeMessagesRequest, ClaudeStream } from "./claude-native.ts";
import { withModelResponse, modelErrorMessage, upstreamModelError, channelUsage, logUsage } from "./model-http.ts";
import { channelImagesArePrivate } from "./channel-images.ts";
import { reasoningLanguageMessages } from "./reasoning-language.ts";
import type { Diagnostics } from "./diagnostics.ts";
import {
  validateReasoningCompatibility, readReasoningDelta, ReasoningAccumulator, encodeReasoningMessages,
} from "./reasoning-compatibility.ts";
/** Completed transcript rows have no protocol reasoning. Quote them as history for these APIs. */
export function thinkingToolHistory(provider: any, tools: unknown[]) {
  if (!tools.length || provider.parameters?.thinking?.type === "disabled") return false;
  let host = "";
  try { host = new URL(provider.base_url).hostname.toLowerCase(); } catch { /* validated before transport */ }
  return provider.parameters?.thinking?.type === "enabled" ||
    host === "api.deepseek.com" || /^deepseek[-/]/i.test(provider.model ?? "");
}
function orderedRequestTools(tools: ModelTool[], registeredOrder?: RegisteredToolOrder) {
  // Provider-specific tool shapes may depend on their original order.
  if (!Array.isArray(tools) || !tools.every(tool => tool?.type === "function" && typeof tool.function?.name === "string"))
    return tools;
  if (registeredOrder) return registeredOrder.order(tools);
  return tools.toSorted((a, b) => {
    const left = a.function.name, right = b.function.name;
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

// Google's stream can send a complete call without an OpenAI delta index.
function geminiToolIndex(delta: any, calls: any[]) {
  if (delta.index != null) {
    if (Number.isSafeInteger(delta.index) && delta.index >= 0) return delta.index;
    throw Error("Gemini 工具响应包含无效的调用序号");
  }
  if (delta.id) {
    const existing = calls.findIndex(call => call?.id === delta.id);
    return existing >= 0 ? existing : calls.length;
  }
  if (calls.length === 1 && !delta.function?.name) return 0;
  throw Error("Gemini 工具响应分片缺少可关联的调用 ID 或序号");
}
export class LLM {
  logger: Logger;
  providers: any[];
  resolver?: (model: string) => any;
  diagnostics?: Diagnostics;
  constructor(
    logger: Logger,
    providers: any[] = [],
    resolver?: (model: string) => any,
  ) {
    this.logger = logger;
    this.providers = providers;
    this.resolver = resolver;
  }
  async chat(opts: any, registeredOrder?: RegisteredToolOrder, toolStream?: ToolStreamGuard) {
    opts = {
      ...opts,
      provider:
        opts.provider ??
        (opts.model &&
          (this.resolver
            ? this.resolver(opts.model)
            : this.providers.find(
                (p) => p.id === opts.model || p.model === opts.model,
              ))),
    };
    if (
      !opts.provider ||
      !opts.provider.model ||
      opts.provider.enabled === false
    )
      throw Error("请先明确选择可用的对话模型");
    const configurationError = modelConfigurationError(
      { type: "chat" },
      {
        ...opts.provider,
        protocol: opts.provider.protocol ?? "openai-compatible",
      },
    );
    if (configurationError) throw Error(configurationError);
    if ((opts.provider.protocol ?? "openai-compatible") !== "openai-compatible")
      throw Error("此模型协议由插件调用，不能用于主干对话");
    const parameters = validateModelParameters(opts.provider.parameters);
    if (isOfficialClaude(opts.provider) && Object.hasOwn(parameters, "cache_control")) {
      throw new ModelConfigError(CLAUDE_CUSTOM_CACHE_CONTROL_ERROR);
    }
    const compatibility = validateReasoningCompatibility(opts.provider.reasoning_compatibility);
    const start = Date.now();
    const privateImages = opts.privateChannelImages === true || channelImagesArePrivate();
    this.logger.info("LLM 请求", { model: opts.provider.model });
    try {
      const encodedMessages = encodeReasoningMessages(
        reasoningLanguageMessages(opts.messages, opts.provider.reasoning_language),
        compatibility,
      );
      const shift = Array.isArray(opts.messages) && Array.isArray(encodedMessages)
        ? encodedMessages.length - opts.messages.length
        : 0;
      const volatileStart = Number.isSafeInteger(opts.cacheVolatileStart)
        ? opts.cacheVolatileStart + shift
        : undefined;
      const body = {
        ...parameters,
        ...(Number.isSafeInteger(opts.max_tokens) && opts.max_tokens > 0
          ? { max_tokens: opts.max_tokens }
          : {}),
        model: opts.provider.model,
        messages: encodedMessages,
        stream: true,
        stream_options: { include_usage: true },
        ...(opts.tools?.length ? { tools: await orderedRequestTools(opts.tools, registeredOrder) } : {}),
        ...(opts.tool_choice === "none" ? { tool_choice: "none" } : {}),
      };
      let endpoint = "/chat/completions", payload: any = body, native = false;
      if (isOfficialClaude(opts.provider)) {
        const converted = claudeMessagesRequest(body, { volatileStart });
        if ("payload" in converted) {
          endpoint = "/messages";
          payload = converted.payload;
          native = true;
        } else {
          this.logger.info("Claude 原生接口暂不支持此请求，改用 OpenAI 兼容接口（无提示缓存）", {
            model: opts.provider.model,
            reason: converted.issue,
          });
        }
      }
      if (!native && Array.isArray(payload.messages)) {
        payload = {
          ...payload,
          messages: payload.messages.map((message: any) =>
            message && typeof message === "object" &&
                (Object.hasOwn(message, "claude_content_blocks") || Object.hasOwn(message, "claude_thinking_blocks"))
              ? (({ claude_content_blocks: _contentBlocks, claude_thinking_blocks: _thinkingBlocks, ...rest }) => rest)(message)
              : message),
        };
      }
      return await withModelResponse(
        opts.provider,
        endpoint,
        payload,
        async (response, trace, progress, sentAt) => {
          if (!response.body) throw Error("模型返回空响应");
          const meter = opts.includePerformance === true ? new InferenceMeter(sentAt) : undefined;
          let buffer = "",
            text = "",
            finishReason: string | undefined,
            usage: any;
          const reasoning = new ReasoningAccumulator(compatibility);
          // Only recognized, non-blank output renews a diary request. SSE comments,
          // role changes, usage snapshots and other metadata do not indicate progress.
          const onReasoning = progress ? (value: string, replace?: boolean) => {
            if (value.trim()) progress();
            opts.onReasoning?.(value, replace);
          } : opts.onReasoning;
          const calls: any[] = [];
          const gemini = isOfficialGemini(opts.provider);
          const decoder = new TextDecoder();
          const claudeStream = native ? new ClaudeStream() : undefined;
          let done = false;
          const handle = (obj: any) => {
            meter?.observe(obj);
            toolStream?.observe(obj, done, native);
            const observed = obj?.choices?.[0]?.delta;
            const observedReasoning = readReasoningDelta(observed, compatibility);
            trace?.emit("response.chunk", { phase: "sse", raw: obj,
              ...(observed?.content === undefined ? {} : { text: observed.content }),
              ...(observedReasoning === undefined ? {} : { reasoning: observedReasoning }),
              ...(observed?.tool_calls === undefined ? {} : { tool_calls: observed.tool_calls }) });
            if (obj?.usage !== undefined && obj?.usage !== null)
              trace?.emit("request.usage", { usage: obj.usage, mode: "snapshot", stage: "interim" });
            if (obj.error) {
              // Partial output is not an unsupported-input rejection before generation.
              if (text || calls.length || reasoning.value()) throw Error(modelErrorMessage(undefined, obj, opts.provider.api_key));
              throw upstreamModelError(undefined, obj, opts.provider.api_key);
            }
            if (obj.usage != null) usage = privateImages ? channelUsage(obj.usage) : obj.usage;
            const choice = obj.choices?.[0];
            if (typeof choice?.finish_reason === "string") {
              trace?.finish({ finish_reason: choice.finish_reason });
              // Only log known protocol labels; an arbitrary value may contain private text.
              finishReason = finishLabel(choice.finish_reason);
            }
            const delta = choice?.delta;
            if (opts.onProtocolDelta && delta && typeof delta === "object")
              opts.onProtocolDelta(structuredClone(delta));
            reasoning.push(delta, onReasoning);
            const currentReasoning = reasoning.value();
            trace?.finish({ ...(currentReasoning === undefined ? {} : { reasoning_content: currentReasoning }) });
            if (delta?.content) {
              if (progress && typeof delta.content === "string" && delta.content.trim()) progress();
              text += delta.content;
              trace?.finish({ text });
              opts.onChunk?.(delta.content);
            }
            for (const c of delta?.tool_calls ?? []) {
              const index = gemini ? geminiToolIndex(c, calls) : c.index;
              if (toolStream && (!Number.isSafeInteger(index) || index < 0 || index >= 0xffffffff ||
                  (c.id && calls[index]?.id && calls[index].id !== c.id))) {
                toolStream.invalidate();
                continue;
              }
              const item = (calls[index] ??= {
                id: "",
                name: "",
                arguments: "",
              });
              if (c.id) item.id = c.id;
              if (c.function?.name) item.name += c.function.name;
              if (c.function?.arguments) item.arguments += c.function.arguments;
              const signature = c.extra_content?.google?.thought_signature;
              if (gemini && typeof signature === "string" && signature.length)
                item.extra_content = { google: { thought_signature: signature } };
            }
            trace?.finish({ text, tool_calls: calls.filter(Boolean) });
          };
          const consume = (line: string) => {
            if (!line.startsWith("data:")) return;
            const data = line.slice(5).trim();
            if (!claudeStream && data === "[DONE]") {
              trace?.emit("response.chunk", { phase: "sse", raw: data });
              done = true;
              return;
            }
            if (!data) return;
            let obj: any;
            try {
              obj = JSON.parse(data);
            } catch {
              trace?.emit("response.chunk", { phase: "sse", raw: data, parse_error: true });
              throw Error("模型服务返回了无效的流式数据");
            }
            if (claudeStream) {
              trace?.emit("response.chunk", { phase: "sse_native", raw: obj });
              for (const c of claudeStream.push(obj)) handle(c);
              if (claudeStream.done) done = true;
              return;
            }
            handle(obj);
          };
          for await (const bytes of response.body) {
            buffer += decoder.decode(bytes, { stream: true });
            let pos;
            while ((pos = buffer.indexOf("\n")) >= 0) {
              consume(buffer.slice(0, pos).trim());
              buffer = buffer.slice(pos + 1);
            }
          }
          buffer += decoder.decode();
          if (buffer.trim()) consume(buffer.trim());
          if (!done) throw Error("模型流意外中断");
          const metrics = meter?.finish();
          this.logger.info("LLM 完成", {
            model: opts.provider.model,
            ms: Date.now() - start,
            usage: logUsage(usage),
            ...(metrics && { performance: metrics }),
            ...(finishReason === undefined ? {} : { finish_reason: finishReason }),
          });
          if (usage !== undefined) trace?.emit("request.usage", { usage, mode: "snapshot", stage: "final" });
          const toolCalls = calls.filter(Boolean);
          if (toolCalls.length !== calls.length) toolStream?.invalidate();
          const protocolReasoning = reasoning.value(Boolean(opts.tools?.length && toolCalls.length));
          const assistantBlocks = claudeStream?.assistantBlocks();
          trace?.finish({ text, tool_calls: toolCalls,
            ...(protocolReasoning === undefined ? {} : { reasoning_content: protocolReasoning }) });
          return { text, toolCalls, usage,
            ...(metrics && { performance: metrics }),
            ...(finishReason === undefined ? {} : { finish_reason: finishReason }),
            ...(protocolReasoning === undefined ? {} : { reasoning_content: protocolReasoning }),
            ...(assistantBlocks?.length ? { claude_content_blocks: assistantBlocks } : {}) };
        },
        opts.signal,
        this.diagnostics,
        privateImages,
        opts.diaryTimeout,
      );
    } catch (error) {
      this.logger.error("LLM 请求失败", { error: privateImages ? "渠道图片请求失败，原始错误不记录"
        : opts.privateTaskData === true ? "临时任务请求失败，原始错误不记录" : error, ms: Date.now() - start });
      throw error;
    }
  }
}
