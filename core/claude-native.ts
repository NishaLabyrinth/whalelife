/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { isOfficialClaude } from "./claude-compat.ts";

const DEFAULT_MAX_TOKENS = 16384;
const EPHEMERAL = { type: "ephemeral" } as const;
const HANDLED = new Set([
  "model", "messages", "stream", "stream_options", "tools", "tool_choice",
  "max_tokens", "max_completion_tokens", "stop",
]);
export const CLAUDE_CUSTOM_CACHE_CONTROL_ERROR =
  "Claude 官方连接暂不支持在高级参数中自定义 cache_control（如 1 小时缓存 TTL）；移除 cache_control 后会自动使用原生接口默认的 5 分钟提示缓存";
const CHOICES: Record<string, { type: "auto" | "none" | "any" }> = {
  auto: { type: "auto" },
  none: { type: "none" },
  required: { type: "any" },
};

export type ClaudeThinkingBlock =
  | { type: "thinking"; thinking: string; signature: string }
  | { type: "redacted_thinking"; data: string };

export type ClaudeAssistantBlock =
  | ClaudeThinkingBlock
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> };

const isRecord = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isPositiveInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

const isCacheableBlock = (target: any): boolean =>
  Boolean(target && target.type !== "thinking" && target.type !== "redacted_thinking");

const sanitizeId = (id: unknown): string =>
  String(id ?? "").replace(/[^a-zA-Z0-9_-]/g, "_") || "toolu_missing";

function extractSystemText(content: unknown): { text: string } | { issue: string } {
  if (typeof content === "string") return { text: content };
  if (content === null || content === undefined) return { text: "" };
  if (!Array.isArray(content)) return { issue: "messages" };
  const texts: string[] = [];
  for (const part of content) {
    if (part?.type === "text" && typeof part.text === "string") {
      if (part.text.length > 0) texts.push(part.text);
    } else {
      return { issue: "messages" };
    }
  }
  return { text: texts.join("\n") };
}

function imagePartToClaude(part: any): any | null {
  const url = part?.image_url?.url;
  if (typeof url !== "string") return null;
  const dataMatch = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(url);
  if (dataMatch) {
    return {
      type: "image",
      source: { type: "base64", media_type: dataMatch[1], data: dataMatch[2] },
    };
  }
  if (/^https?:\/\//i.test(url)) {
    return { type: "image", source: { type: "url", url } };
  }
  return null;
}

function contentPartsToClaude(content: unknown): { blocks: any[] } | { issue: string } {
  if (typeof content === "string") {
    return { blocks: content.trim() ? [{ type: "text", text: content }] : [] };
  }
  if (content === null || content === undefined) return { blocks: [] };
  if (!Array.isArray(content)) return { issue: "messages" };
  const blocks: any[] = [];
  for (const part of content) {
    if (part?.type === "text" && typeof part.text === "string") {
      if (part.text.trim()) blocks.push({ type: "text", text: part.text });
    } else if (part?.type === "image_url") {
      const image = imagePartToClaude(part);
      if (!image) return { issue: "messages" };
      blocks.push(image);
    } else {
      return { issue: "messages" };
    }
  }
  return { blocks };
}

function parseToolInput(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function copyThinkingBlocks(raw: unknown): ClaudeThinkingBlock[] {
  if (!Array.isArray(raw)) return [];
  const blocks: ClaudeThinkingBlock[] = [];
  for (const block of raw) {
    if (block?.type === "thinking" && typeof block.thinking === "string" && typeof block.signature === "string") {
      blocks.push({ type: "thinking", thinking: block.thinking, signature: block.signature });
    } else if (block?.type === "redacted_thinking" && typeof block.data === "string") {
      blocks.push({ type: "redacted_thinking", data: block.data });
    }
  }
  return blocks;
}

function copyAssistantBlocks(raw: unknown): ClaudeAssistantBlock[] {
  if (!Array.isArray(raw)) return [];
  const blocks: ClaudeAssistantBlock[] = [];
  for (const block of raw) {
    if (block?.type === "thinking" && typeof block.thinking === "string" && typeof block.signature === "string") {
      blocks.push({ type: "thinking", thinking: block.thinking, signature: block.signature });
    } else if (block?.type === "redacted_thinking" && typeof block.data === "string") {
      blocks.push({ type: "redacted_thinking", data: block.data });
    } else if (block?.type === "text" && typeof block.text === "string" && block.text.length > 0) {
      blocks.push({ type: "text", text: block.text });
    } else if (block?.type === "tool_use") {
      blocks.push({
        type: "tool_use",
        id: sanitizeId(block.id),
        name: String(block.name ?? ""),
        input: isRecord(block.input) ? structuredClone(block.input) : {},
      });
    }
  }
  return blocks;
}

/** 返回导致必须回退兼容层的字段名；null 表示可走原生接口。 */
export function claudeNativeParameterIssue(body: unknown): string | null {
  if (!isRecord(body)) return "parameters";
  for (const [key, value] of Object.entries(body)) {
    if (value !== undefined && !HANDLED.has(key)) return key;
  }
  if (body.max_tokens !== undefined && !isPositiveInt(body.max_tokens)) {
    return "max_tokens";
  }
  if (body.max_completion_tokens !== undefined && !isPositiveInt(body.max_completion_tokens)) {
    return "max_completion_tokens";
  }
  if (body.tool_choice !== undefined && (typeof body.tool_choice !== "string" || !Object.hasOwn(CHOICES, body.tool_choice))) {
    return "tool_choice";
  }
  if (
    body.stop !== undefined &&
    typeof body.stop !== "string" &&
    !(Array.isArray(body.stop) && body.stop.every(item => typeof item === "string"))
  ) {
    return "stop";
  }
  if (body.tools !== undefined) {
    if (
      !Array.isArray(body.tools) ||
      body.tools.some(tool => tool?.type !== "function" || typeof tool?.function?.name !== "string")
    ) {
      return "tools";
    }
  }
  return null;
}

/** 返回导致官方 Claude 无法走原生接口的配置参数问题；非官方连接或兼容配置返回 null。 */
export function claudeNativeConfigIssue(provider: any): string | null {
  if (!isOfficialClaude(provider)) return null;
  return claudeNativeParameterIssue(provider?.parameters ?? {});
}

export function usesNativeClaude(provider: any): boolean {
  return isOfficialClaude(provider) && !claudeNativeConfigIssue(provider);
}

export function claudeMessagesRequest(
  body: any,
  options: { volatileStart?: number } = {},
): { payload: any } | { issue: string } {
  const issue = claudeNativeParameterIssue(body);
  if (issue) return { issue };

  const payload: Record<string, any> = {
    model: body.model,
    max_tokens: body.max_tokens ?? body.max_completion_tokens ?? DEFAULT_MAX_TOKENS,
    stream: true,
  };
  if (body.stop !== undefined) {
    payload.stop_sequences = typeof body.stop === "string" ? [body.stop] : [...body.stop];
  }
  if (body.tool_choice !== undefined) {
    payload.tool_choice = { ...CHOICES[body.tool_choice] };
  }

  let tools: any[] | undefined;
  if (Array.isArray(body.tools) && body.tools.length > 0) {
    tools = body.tools.map((tool: any) => {
      const fn = tool.function;
      return {
        name: fn.name,
        ...(typeof fn.description === "string" ? { description: fn.description } : {}),
        input_schema: fn.parameters ?? { type: "object", properties: {} },
      };
    });
    payload.tools = tools;
  }

  const rawMessages = Array.isArray(body.messages) ? body.messages : [];
  let leading = 0;
  while (leading < rawMessages.length && rawMessages[leading]?.role === "system") leading++;

  const system: Array<{ type: "text"; text: string; cache_control?: typeof EPHEMERAL }> = [];
  for (let i = 0; i < leading; i++) {
    const extracted = extractSystemText(rawMessages[i]?.content);
    if ("issue" in extracted) return extracted;
    if (extracted.text.trim()) system.push({ type: "text", text: extracted.text });
  }
  if (system.length > 0) payload.system = system;

  const outMessages: Array<{ role: "user" | "assistant"; content: any[] }> = [];
  const ends: Array<{ m: number; b: number } | undefined> = new Array(rawMessages.length);

  for (let i = leading; i < rawMessages.length; i++) {
    const msg = rawMessages[i];
    if (!msg) continue;
    let role: "user" | "assistant" = "user";
    const blocks: any[] = [];

    if (msg.role === "system") {
      // Preserve non-leading system role semantics via the compatible API fallback.
      return { issue: "messages" };
    } else if (msg.role === "user") {
      role = "user";
      const converted = contentPartsToClaude(msg.content);
      if ("issue" in converted) return converted;
      blocks.push(...converted.blocks);
    } else if (msg.role === "assistant") {
      role = "assistant";
      const copied = copyAssistantBlocks(msg.claude_content_blocks);
      if (copied.length > 0) {
        blocks.push(...copied);
      } else {
        const attachedThinking = copyThinkingBlocks(msg.claude_thinking_blocks);
        blocks.push(...attachedThinking);
        if (typeof msg.content === "string") {
          if (msg.content.trim()) blocks.push({ type: "text", text: msg.content });
        } else if (Array.isArray(msg.content)) {
          for (const part of msg.content) {
            if (part?.type === "thinking" || part?.type === "redacted_thinking") {
              if (!attachedThinking.length) {
                const converted = copyThinkingBlocks([part]);
                if (!converted.length) return { issue: "messages" };
                blocks.push(...converted);
              }
            } else if (part?.type === "text" && typeof part.text === "string") {
              if (part.text.trim()) blocks.push({ type: "text", text: part.text });
            } else {
              return { issue: "messages" };
            }
          }
        } else if (msg.content !== null && msg.content !== undefined) {
          return { issue: "messages" };
        }
        if (Array.isArray(msg.tool_calls)) {
          for (const call of msg.tool_calls) {
            blocks.push({
              type: "tool_use",
              id: sanitizeId(call?.id),
              name: String(call?.function?.name ?? ""),
              input: parseToolInput(call?.function?.arguments),
            });
          }
        }
      }
    } else if (msg.role === "tool") {
      role = "user";
      const toolResult: Record<string, any> = {
        type: "tool_result",
        tool_use_id: sanitizeId(msg.tool_call_id),
      };
      if (typeof msg.content === "string") {
        if (msg.content.length > 0) toolResult.content = msg.content;
      } else if (Array.isArray(msg.content)) {
        const converted = contentPartsToClaude(msg.content);
        if ("issue" in converted) return converted;
        if (converted.blocks.length > 0) toolResult.content = converted.blocks;
      } else if (msg.content !== null && msg.content !== undefined) {
        return { issue: "messages" };
      }
      blocks.push(toolResult);
    }

    if (blocks.length === 0) continue;
    const prev = outMessages.at(-1);
    if (prev && prev.role === role) {
      prev.content.push(...blocks);
      ends[i] = { m: outMessages.length - 1, b: prev.content.length - 1 };
    } else {
      outMessages.push({ role, content: blocks });
      ends[i] = { m: outMessages.length - 1, b: blocks.length - 1 };
    }
  }

  if (outMessages.length === 0) return { issue: "messages" };

  if (outMessages[0].role === "assistant") {
    outMessages.unshift({ role: "user", content: [{ type: "text", text: "（以下为此前的对话）" }] });
    for (let i = 0; i < ends.length; i++) {
      if (ends[i]) ends[i] = { m: ends[i]!.m + 1, b: ends[i]!.b };
    }
  }
  payload.messages = outMessages;

  let marks = 0;
  const mark = (target: any) => {
    if (target && !target.cache_control && marks < 4 && isCacheableBlock(target)) {
      target.cache_control = { ...EPHEMERAL };
      marks++;
      return true;
    }
    return false;
  };
  const findCacheableUpTo = (mStart: number, bStart?: number) => {
    for (let m = mStart; m >= 0; m--) {
      const content = outMessages[m]?.content;
      if (!Array.isArray(content) || !content.length) continue;
      const top = m === mStart && bStart !== undefined ? Math.min(bStart, content.length - 1) : content.length - 1;
      for (let b = top; b >= 0; b--) {
        if (isCacheableBlock(content[b])) return content[b];
      }
    }
    return undefined;
  };

  if (tools && tools.length > 0) mark(tools.at(-1));

  const volatileStart = options.volatileStart;
  if (Number.isSafeInteger(volatileStart) && volatileStart! >= leading && volatileStart! < rawMessages.length) {
    if (system.length > 0) mark(system.at(-1));
    for (let k = volatileStart! - 1; k >= leading; k--) {
      const ptr = ends[k];
      if (ptr) {
        mark(findCacheableUpTo(ptr.m, ptr.b));
        break;
      }
    }
    let hasToolAfter = false;
    for (let i = volatileStart! + 1; i < rawMessages.length; i++) {
      if (rawMessages[i]?.role === "tool") {
        hasToolAfter = true;
        break;
      }
    }
    if (hasToolAfter && outMessages.length > 0) {
      mark(findCacheableUpTo(outMessages.length - 1));
    }
  }

  return { payload };
}

function mapStopReason(reason: string): string {
  if (reason === "end_turn" || reason === "stop_sequence") return "stop";
  if (reason === "max_tokens" || reason === "model_context_window_exceeded") return "length";
  if (reason === "tool_use") return "tool_calls";
  if (reason === "refusal") return "content_filter";
  return reason;
}

type StreamBlock =
  | { kind: "text"; index: number; text: string; stopped: boolean }
  | { kind: "thinking"; index: number; thinking: string; signature: string; stopped: boolean }
  | { kind: "redacted_thinking"; index: number; data: string; stopped: boolean }
  | {
      kind: "tool_use";
      index: number;
      toolIndex: number;
      id: string;
      name: string;
      args: string;
      initialInput: Record<string, unknown>;
      stopped: boolean;
    };

export class ClaudeStream {
  done = false;
  private blocks = new Map<number, StreamBlock>();
  private usage: Record<string, number> = {};
  private seenUsage = false;
  private stopReason: string | undefined;
  private next = 0;

  private recordUsage(raw: unknown) {
    if (!isRecord(raw)) return;
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === "number" && Number.isFinite(value)) {
        this.usage[key] = value;
        this.seenUsage = true;
      }
    }
  }

  /** 按服务端原始 content_block index 顺序导出已完成的内容块，供同轮工具续传。 */
  assistantBlocks(): ClaudeAssistantBlock[] {
    const out: ClaudeAssistantBlock[] = [];
    const ordered = [...this.blocks.values()].sort((a, b) => a.index - b.index);
    const allTools = ordered.filter((entry): entry is Extract<StreamBlock, { kind: "tool_use" }> => entry.kind === "tool_use");
    const toolsComplete = this.stopReason === "tool_use" && allTools.every(entry => entry.stopped);
    for (const entry of ordered) {
      if (entry.kind === "thinking") {
        if (entry.stopped) out.push({ type: "thinking", thinking: entry.thinking, signature: entry.signature });
      } else if (entry.kind === "redacted_thinking") {
        if (entry.stopped) out.push({ type: "redacted_thinking", data: entry.data });
      } else if (entry.kind === "text") {
        if ((entry.stopped || this.done) && entry.text.length > 0) out.push({ type: "text", text: entry.text });
      } else if (entry.kind === "tool_use") {
        if (toolsComplete) {
          out.push({
            type: "tool_use",
            id: entry.id,
            name: entry.name,
            input: entry.args.trim() === "" ? structuredClone(entry.initialInput) : parseToolInput(entry.args),
          });
        }
      }
    }
    return out;
  }

  thinkingBlocks(): ClaudeThinkingBlock[] {
    return this.assistantBlocks().filter((block): block is ClaudeThinkingBlock =>
      block.type === "thinking" || block.type === "redacted_thinking");
  }

  push(event: any): any[] {
    if (!isRecord(event) || typeof event.type !== "string") return [];
    switch (event.type) {
      case "message_start": {
        this.recordUsage(event.message?.usage);
        return [];
      }
      case "content_block_start": {
        const block = event.content_block;
        if (block?.type === "text") {
          const initial = typeof block.text === "string" ? block.text : "";
          if (Number.isSafeInteger(event.index)) {
            this.blocks.set(event.index, { kind: "text", index: event.index, text: initial, stopped: false });
          }
          return initial.length > 0
            ? [{ choices: [{ index: 0, delta: { content: initial } }] }]
            : [];
        }
        if (block?.type === "thinking" && Number.isSafeInteger(event.index)) {
          const initial = typeof block.thinking === "string" ? block.thinking : "";
          const signature = typeof block.signature === "string" ? block.signature : "";
          this.blocks.set(event.index, { kind: "thinking", index: event.index, thinking: initial, signature, stopped: false });
          return initial.length > 0
            ? [{ choices: [{ index: 0, delta: { reasoning_content: initial } }] }]
            : [];
        }
        if (block?.type === "redacted_thinking" && Number.isSafeInteger(event.index)) {
          const data = typeof block.data === "string" ? block.data : "";
          this.blocks.set(event.index, { kind: "redacted_thinking", index: event.index, data, stopped: false });
          return [];
        }
        if (block?.type === "tool_use" && Number.isSafeInteger(event.index)) {
          const toolIndex = this.next++;
          this.blocks.set(event.index, {
            kind: "tool_use",
            index: event.index,
            toolIndex,
            id: typeof block.id === "string" ? block.id : "",
            name: typeof block.name === "string" ? block.name : "",
            args: "",
            initialInput: isRecord(block.input) ? structuredClone(block.input) : {},
            stopped: false,
          });
          return [];
        }
        return [];
      }
      case "content_block_delta": {
        const delta = event.delta;
        if (delta?.type === "text_delta" && typeof delta.text === "string") {
          const entry = this.blocks.get(event.index);
          if (entry && entry.kind === "text") entry.text += delta.text;
          return delta.text.length > 0
            ? [{ choices: [{ index: 0, delta: { content: delta.text } }] }]
            : [];
        }
        if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
          const entry = this.blocks.get(event.index);
          if (entry && entry.kind === "thinking") entry.thinking += delta.thinking;
          return delta.thinking.length > 0
            ? [{ choices: [{ index: 0, delta: { reasoning_content: delta.thinking } }] }]
            : [];
        }
        if (delta?.type === "signature_delta" && typeof delta.signature === "string") {
          const entry = this.blocks.get(event.index);
          if (entry && entry.kind === "thinking") entry.signature += delta.signature;
          return [];
        }
        if (delta?.type === "input_json_delta" && typeof delta.partial_json === "string") {
          const entry = this.blocks.get(event.index);
          if (entry && entry.kind === "tool_use") entry.args += delta.partial_json;
          return [];
        }
        return [];
      }
      case "content_block_stop": {
        const entry = this.blocks.get(event.index);
        if (entry) entry.stopped = true;
        return [];
      }
      case "message_delta": {
        this.recordUsage(event.usage);
        const stopReason = event.delta?.stop_reason;
        if (typeof stopReason === "string" && stopReason.length > 0) {
          this.stopReason = stopReason;
          return [{
            choices: [{ index: 0, delta: {}, finish_reason: mapStopReason(stopReason) }],
          }];
        }
        return [];
      }
      case "message_stop": {
        this.done = true;
        const out: any[] = [];
        const tools = [...this.blocks.values()]
          .filter((entry): entry is Extract<StreamBlock, { kind: "tool_use" }> => entry.kind === "tool_use")
          .sort((a, b) => a.toolIndex - b.toolIndex);
        if (tools.length > 0 && this.stopReason === "tool_use") {
          if (tools.every(tool => tool.stopped)) {
            out.push({
              choices: [{
                index: 0,
                delta: {
                  tool_calls: tools.map(tool => ({
                    index: tool.toolIndex,
                    id: tool.id,
                    type: "function",
                    function: {
                      name: tool.name,
                      arguments: tool.args.trim() === "" ? JSON.stringify(tool.initialInput) : tool.args,
                    },
                  })),
                },
              }],
            });
          }
        }
        if (this.seenUsage) {
          const hasInput = Object.hasOwn(this.usage, "input_tokens");
          const hasWrite = Object.hasOwn(this.usage, "cache_creation_input_tokens");
          const hasRead = Object.hasOwn(this.usage, "cache_read_input_tokens");
          const hasOut = Object.hasOwn(this.usage, "output_tokens");
          const input = hasInput ? this.usage.input_tokens : 0;
          const w = hasWrite ? this.usage.cache_creation_input_tokens : 0;
          const r = hasRead ? this.usage.cache_read_input_tokens : 0;
          const outTokens = hasOut ? this.usage.output_tokens : 0;
          const promptTokens = input + w + r;
          const usage: Record<string, any> = {};
          if (hasInput || hasWrite || hasRead) usage.prompt_tokens = promptTokens;
          if (hasOut) usage.completion_tokens = outTokens;
          if ((hasInput || hasWrite || hasRead) && hasOut) usage.total_tokens = promptTokens + outTokens;
          if (hasRead) {
            usage.prompt_tokens_details = { cached_tokens: r };
            usage.prompt_cache_hit_tokens = r;
            if (hasInput || hasWrite) usage.prompt_cache_miss_tokens = input + w;
          }
          if (hasWrite) usage.cache_creation_input_tokens = w;
          out.push({ choices: [], usage });
        }
        return out;
      }
      case "error": {
        return [{ error: event.error ?? { type: "api_error", message: "" } }];
      }
      default:
        return [];
    }
  }
}
