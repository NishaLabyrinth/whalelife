/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { cacheTestPlan } from "../core/cache-probe.ts";
import { CLAUDE_CUSTOM_CACHE_CONTROL_ERROR, claudeMessagesRequest, claudeNativeParameterIssue, ClaudeStream } from "../core/claude-native.ts";
import { contextFrame, sessionContextLayout, supportsContextPrefix } from "../core/context-material.ts";
import { LLM } from "../core/llm.ts";
import { Memory } from "../core/memory.ts";
import { MemoryEngine } from "../core/memory-engine.ts";
import { ModelConfig } from "../core/model-config.ts";
import { modelUsageDetails } from "../core/model-usage.ts";
import { Sessions } from "../core/session.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const { renderModels } = await import(new URL("../core/ui/models.js", import.meta.url).href);

const logger: any = { secrets: [], info() {}, warn() {}, error() {} };
const officialProvider = {
  base_url: "https://api.anthropic.com/v1",
  model: "claude-sonnet-5-5",
  api_key: "test",
  protocol: "openai-compatible",
  enabled: true,
};

function countCacheControls(payload: any): number {
  let count = 0;
  for (const t of payload.tools ?? []) if (t?.cache_control) count++;
  for (const s of payload.system ?? []) if (s?.cache_control) count++;
  for (const m of payload.messages ?? []) {
    if (Array.isArray(m?.content)) {
      for (const b of m.content) if (b?.cache_control) count++;
    }
  }
  return count;
}

function claudeSseResponse(events: Array<[string, any]>) {
  const text = events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join("");
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

async function sessionFixture(
  t: TestContext,
  opts: {
    callTool?: (name: string, args: any) => Promise<any>;
    model?: string;
    parameters?: Record<string, unknown>;
    tools?: any[];
    timezone?: string;
    memory?: Record<string, unknown>;
  } = {},
) {
  const root = await temporaryDirectory("whale-claude-native-");
  const memory = new Memory(join(root, "memory"), logger);
  const engine = new MemoryEngine(memory);
  const config: any = {
    ...(opts.timezone ? { timezone: opts.timezone } : {}),
    providers: [{ id: "claude", protocol: "openai-compatible", base_url: "https://api.anthropic.com/v1", api_key: "test", enabled: true }],
    models: [{ id: "chat", provider: "claude", model: opts.model ?? "claude-sonnet-5-5", type: "chat", enabled: true, parameters: opts.parameters ?? {}, context_window: 200000 }],
    model_bindings: { chat: "chat" },
    personas: { p: { name: "测试", file: "persona.md", model: "chat" } },
    channels: { web: { persona: "p", permission: "full" } },
    memory: opts.memory ?? { diary_enabled: false },
  };
  const listedTools = opts.tools ?? [{ type: "function", function: { name: "ping", parameters: { type: "object", properties: {} } } }];
  const tools = {
    list: () => listedTools,
    call: (name: string, args: any) => opts.callTool ? opts.callTool(name, args) : Promise.resolve({ ok: true, result: "pong" }),
    openIsolatedContext: () => ({ id: "isolated", entries: new Map() }),
    closeIsolatedContext: () => {},
  };
  const sessions = new Sessions(root, config, { logger, memory, memoryEngine: engine, tools, llm: new LLM(logger) });
  t.after(async () => { await sessions.close(); await memory.queue; });
  await memory.init();
  await writeFile(join(root, "persona.md"), "你是测试助手。");
  await memory.saveSessionMeta("one", {});
  return { root, memory, engine, config, sessions };
}

test("claudeMessagesRequest converts system, messages, tools, images, empty text and sanitizes ids", () => {
  const result = claudeMessagesRequest({
    model: "claude-sonnet-5-5",
    stream: true,
    stream_options: { include_usage: true },
    messages: [
      { role: "system", content: "主干规则" },
      { role: "system", content: [{ type: "text", text: "日记A" }, { type: "text", text: "日记B" }] },
      { role: "system", content: "   " },
      { role: "user", content: "   " },
      { role: "user", content: [{ type: "text", text: "看图" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] },
      {
        role: "assistant",
        content: "",
        reasoning_content: "secret thinking",
        tool_calls: [{ id: "call:1/2", type: "function", function: { name: "read_file", arguments: "{\"path\":\"a.txt\"}" }, extra_content: { google: { thought_signature: "sig" } } }],
      },
      { role: "tool", tool_call_id: "call:1/2", content: "文件内容" },
      { role: "user", content: [{ type: "text", text: "附件说明" }, { type: "image_url", image_url: { url: "https://example.com/a.png" } }] },
      { role: "user", content: "继续" },
    ],
  });

  assert.ok("payload" in result);
  const { payload } = result;
  assert.equal("stream_options" in payload, false);
  assert.equal("cache_control" in payload, false);
  assert.deepEqual(payload.system, [
    { type: "text", text: "主干规则" },
    { type: "text", text: "日记A\n日记B" },
  ]);
  assert.equal(payload.messages.length, 3);
  assert.equal(payload.messages[0].role, "user");
  assert.deepEqual(payload.messages[0].content, [
    { type: "text", text: "看图" },
    { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
  ]);
  assert.equal(payload.messages[1].role, "assistant");
  assert.deepEqual(payload.messages[1].content, [
    { type: "tool_use", id: "call_1_2", name: "read_file", input: { path: "a.txt" } },
  ]);
  assert.equal(payload.messages[2].role, "user");
  assert.deepEqual(payload.messages[2].content, [
    { type: "tool_result", tool_use_id: "call_1_2", content: "文件内容" },
    { type: "text", text: "附件说明" },
    { type: "image", source: { type: "url", url: "https://example.com/a.png" } },
    { type: "text", text: "继续" },
  ]);
});

test("claudeMessagesRequest rejects non-leading system messages and LLM.chat preserves role semantics via compatible API", async t => {
  const mixed = [
    { role: "user", content: "问" },
    { role: "system", content: "必须遵守的系统约束" },
  ];
  assert.deepEqual(claudeMessagesRequest({ model: "claude-sonnet-5-5", messages: mixed }), { issue: "messages" });

  const requests: { url: string; headers: Headers; body: any }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
    return new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })}\n\ndata: [DONE]\n\n`,
    );
  });

  const reply = await new LLM(logger).chat({ provider: officialProvider, messages: mixed });
  assert.equal(reply.text, "ok");
  assert.equal(requests[0].url, "https://api.anthropic.com/v1/chat/completions");
  assert.equal(requests[0].headers.has("anthropic-version"), false);
  assert.deepEqual(requests[0].body.messages, mixed);
});

test("claudeMessagesRequest prepends placeholder user when converted first message is assistant", () => {
  const result = claudeMessagesRequest({
    model: "claude-sonnet-5-5",
    messages: [
      { role: "system", content: "规则" },
      { role: "assistant", content: "之前的回复" },
      { role: "user", content: "【WhaleLife 本轮参考资料】12:00" },
      { role: "user", content: "现在的问题" },
    ],
  }, { volatileStart: 2 });

  assert.ok("payload" in result);
  const { payload } = result;
  assert.equal(payload.messages[0].role, "user");
  assert.deepEqual(payload.messages[0].content, [{ type: "text", text: "（以下为此前的对话）" }]);
  assert.equal(payload.messages[1].role, "assistant");
  assert.deepEqual(payload.messages[1].content[0].cache_control, { type: "ephemeral" });
});

test("cache breakpoints follow volatileStart and stay within 4 blocks", () => {
  const tools = [
    { type: "function", function: { name: "a", parameters: { type: "object" } } },
    { type: "function", function: { name: "b" } },
  ];
  const baseMessages = [
    { role: "system", content: "rules" },
    { role: "system", content: "diaries" },
    { role: "user", content: "hi" },
    { role: "assistant", content: "hello" },
    { role: "user", content: "【WhaleLife 本轮参考资料】timed" },
    { role: "user", content: "next" },
  ];

  const standard = claudeMessagesRequest({ model: "claude-sonnet-5-5", tools, messages: baseMessages });
  assert.ok("payload" in standard);
  assert.equal(standard.payload.tools[0].cache_control, undefined);
  assert.deepEqual(standard.payload.tools[1].cache_control, { type: "ephemeral" });
  assert.equal(standard.payload.system[1].cache_control, undefined);
  assert.equal(countCacheControls(standard.payload), 1);

  const stable = claudeMessagesRequest({ model: "claude-sonnet-5-5", tools, messages: baseMessages }, { volatileStart: 4 });
  assert.ok("payload" in stable);
  assert.deepEqual(stable.payload.tools[1].cache_control, { type: "ephemeral" });
  assert.equal(stable.payload.system[0].cache_control, undefined);
  assert.deepEqual(stable.payload.system[1].cache_control, { type: "ephemeral" });
  assert.deepEqual(stable.payload.messages[1].content[0].cache_control, { type: "ephemeral" });
  assert.equal(countCacheControls(stable.payload), 3);

  const withToolTurn = claudeMessagesRequest({
    model: "claude-sonnet-5-5",
    tools,
    messages: [
      ...baseMessages,
      { role: "assistant", content: null, tool_calls: [{ id: "t1", type: "function", function: { name: "a", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "t1", content: "ok" },
    ],
  }, { volatileStart: 4 });
  assert.ok("payload" in withToolTurn);
  assert.deepEqual(withToolTurn.payload.messages.at(-1).content.at(-1).cache_control, { type: "ephemeral" });
  assert.equal(countCacheControls(withToolTurn.payload), 4);
});

test("sampling parameters (temperature, top_p, top_k) and unsupported params fall back to compatible API", async t => {
  assert.equal(claudeNativeParameterIssue({ model: "claude-sonnet-4-6", temperature: 0.3 }), "temperature");
  assert.equal(claudeNativeParameterIssue({ model: "claude-sonnet-4-6", top_p: 0.9 }), "top_p");
  assert.equal(claudeNativeParameterIssue({ model: "claude-sonnet-4-6", top_k: 40 }), "top_k");
  assert.equal(claudeNativeParameterIssue({ model: "claude-sonnet-5-5", thinking: { type: "enabled" } }), "thinking");
  assert.equal(claudeNativeParameterIssue({ model: "claude-sonnet-5-5", reasoning_effort: "high" }), "reasoning_effort");
  assert.equal(claudeNativeParameterIssue({ model: "claude-sonnet-5-5", tool_choice: "none" }), null);
  assert.equal(claudeNativeParameterIssue({ model: "claude-sonnet-5-5", tool_choice: { type: "function" } }), "tool_choice");

  const def = claudeMessagesRequest({ model: "claude-sonnet-5-5", messages: [{ role: "user", content: "hi" }] });
  assert.ok("payload" in def);
  assert.equal(def.payload.max_tokens, 16384);

  const mapped = claudeMessagesRequest({
    model: "claude-sonnet-5-5",
    max_completion_tokens: 2048,
    stop: "END",
    tool_choice: "required",
    messages: [{ role: "user", content: "hi" }],
  });
  assert.ok("payload" in mapped);
  assert.equal(mapped.payload.max_tokens, 2048);
  assert.deepEqual(mapped.payload.stop_sequences, ["END"]);
  assert.deepEqual(mapped.payload.tool_choice, { type: "any" });

  const requests: { url: string; headers: Headers; body: any }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
    return new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { content: "compat" }, finish_reason: "stop" }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })}\n\ndata: [DONE]\n\n`,
    );
  });

  const reply = await new LLM(logger).chat({
    provider: { ...officialProvider, model: "claude-sonnet-4-6", parameters: { temperature: 0.3 } },
    messages: [{ role: "user", content: "hi" }],
  });
  assert.equal(reply.text, "compat");
  assert.equal(requests[0].url, "https://api.anthropic.com/v1/chat/completions");
  assert.equal(requests[0].headers.has("anthropic-version"), false);
  assert.equal(requests[0].body.temperature, 0.3);
});

test("ClaudeStream buffers tool calls until stop_reason=tool_use, preserves thinking, and keeps unreported cache null", () => {
  const stream = new ClaudeStream();
  const chunks: any[] = [];
  const feed = [
    { type: "message_start", message: { usage: { input_tokens: 100, cache_creation_input_tokens: 200, cache_read_input_tokens: 5000, output_tokens: 1 } } },
    { type: "ping" },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hmm" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-abc" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "你好" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "！" } },
    { type: "content_block_stop", index: 1 },
    { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_1", name: "lookup", input: {} } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: "{\"q\":" } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: "\"tide\"}" } },
    { type: "content_block_stop", index: 2 },
    { type: "content_block_start", index: 3, content_block: { type: "tool_use", id: "toolu_2", name: "ping", input: {} } },
    { type: "content_block_stop", index: 3 },
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 50 } },
    { type: "message_stop" },
  ];
  for (const ev of feed) chunks.push(...stream.push(ev));

  assert.equal(stream.done, true);
  assert.deepEqual(stream.thinkingBlocks(), [{ type: "thinking", thinking: "hmm", signature: "sig-abc" }]);
  assert.deepEqual(chunks, [
    { choices: [{ index: 0, delta: { reasoning_content: "hmm" } }] },
    { choices: [{ index: 0, delta: { content: "你好" } }] },
    { choices: [{ index: 0, delta: { content: "！" } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    {
      choices: [{
        index: 0,
        delta: {
          tool_calls: [
            { index: 0, id: "toolu_1", type: "function", function: { name: "lookup", arguments: "{\"q\":\"tide\"}" } },
            { index: 1, id: "toolu_2", type: "function", function: { name: "ping", arguments: "{}" } },
          ],
        },
      }],
    },
    {
      choices: [],
      usage: {
        prompt_tokens: 5300,
        completion_tokens: 50,
        total_tokens: 5350,
        prompt_tokens_details: { cached_tokens: 5000 },
        prompt_cache_hit_tokens: 5000,
        prompt_cache_miss_tokens: 300,
        cache_creation_input_tokens: 200,
      },
    },
  ]);

  const details = modelUsageDetails(chunks.at(-1)?.usage, officialProvider);
  assert.equal(details.cache.hit_tokens, 5000);
  assert.equal(details.cache.miss_tokens, 300);

  const unreportedStream = new ClaudeStream();
  const unreportedChunks: any[] = [];
  for (const ev of [
    { type: "message_start", message: { usage: { input_tokens: 100, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "ok" } },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 20 } },
    { type: "message_stop" },
  ]) unreportedChunks.push(...unreportedStream.push(ev));
  const unreportedUsage = unreportedChunks.at(-1)?.usage;
  assert.deepEqual(unreportedUsage, { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 });
  const unreportedDetails = modelUsageDetails(unreportedUsage, officialProvider);
  assert.deepEqual(unreportedDetails.cache, { hit_tokens: null, miss_tokens: null, hit_percent: null });
  assert.equal(unreportedDetails.cost?.amount, null);
  assert.ok((unreportedDetails.cost?.min ?? 0) < (unreportedDetails.cost?.max ?? 0));

  const zeroCacheStream = new ClaudeStream();
  let zeroChunks: any[] = [];
  for (const ev of [
    { type: "message_start", message: { usage: { input_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0 } } },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 20 } },
    { type: "message_stop" },
  ]) zeroChunks.push(...zeroCacheStream.push(ev));
  const zeroDetails = modelUsageDetails(zeroChunks.at(-1)?.usage, officialProvider);
  assert.deepEqual(zeroDetails.cache, { hit_tokens: 0, miss_tokens: 100, hit_percent: 0 });
  assert.equal(typeof zeroDetails.cost?.amount, "number");

  const errChunks = new ClaudeStream().push({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } });
  assert.deepEqual(errChunks, [{ error: { type: "overloaded_error", message: "Overloaded" } }]);
});

test("Sessions.chat skips truncated tool_use on max_tokens without replaying, and runs complete empty-arg tool_use once", async t => {
  let executed = 0;
  let fetchCalls = 0;
  const f = await sessionFixture(t, {
    callTool: async (_name, args) => {
      executed++;
      return { ok: true, result: { echoed: args } };
    },
  });

  t.mock.method(globalThis, "fetch", async () => {
    fetchCalls++;
    return claudeSseResponse([
      ["message_start", { type: "message_start", message: { usage: { input_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_trunc", name: "ping", input: {} } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 5 } }],
      ["message_stop", { type: "message_stop" }],
    ]);
  });

  await assert.rejects(f.sessions.chat("one", "测试截断", () => {}), /上限|截断|空/);
  assert.equal(executed, 0);
  assert.equal(fetchCalls, 1);

  executed = 0;
  fetchCalls = 0;
  t.mock.restoreAll();
  t.mock.method(globalThis, "fetch", async () => {
    fetchCalls++;
    if (fetchCalls === 1) {
      return claudeSseResponse([
        ["message_start", { type: "message_start", message: { usage: { input_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_ok", name: "ping", input: {} } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    }
    return claudeSseResponse([
      ["message_start", { type: "message_start", message: { usage: { input_tokens: 30, cache_creation_input_tokens: 0, cache_read_input_tokens: 20, output_tokens: 0 } } }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "完成" } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } }],
      ["message_stop", { type: "message_stop" }],
    ]);
  });

  const reply = await f.sessions.chat("one", "测试正常空参", () => {});
  assert.equal(reply, "完成");
  assert.equal(executed, 1);
  assert.equal(fetchCalls, 2);
});

test("Sessions.chat preserves thinking and redacted_thinking with signature only within the same tool turn", async t => {
  const f = await sessionFixture(t);
  const requests: any[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requests.push(body);
    if (requests.length === 1) {
      return claudeSseResponse([
        ["message_start", { type: "message_start", message: { usage: { input_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "先检查工具" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-round-1" } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "redacted_thinking", data: "enc-payload-1" } }],
        ["content_block_stop", { type: "content_block_stop", index: 1 }],
        ["content_block_start", { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_think", name: "ping", input: {} } }],
        ["content_block_stop", { type: "content_block_stop", index: 2 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 15 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    }
    return claudeSseResponse([
      ["message_start", { type: "message_start", message: { usage: { input_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 20, output_tokens: 0 } } }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "第一轮答复" } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } }],
      ["message_stop", { type: "message_stop" }],
    ]);
  });

  const reply1 = await f.sessions.chat("one", "带思考调用工具", () => {});
  assert.equal(reply1, "第一轮答复");
  assert.equal(requests.length, 2);

  const continuationAssistant = requests[1].messages.find((m: any) => m.role === "assistant");
  assert.deepEqual(continuationAssistant.content, [
    { type: "thinking", thinking: "先检查工具", signature: "sig-round-1" },
    { type: "redacted_thinking", data: "enc-payload-1" },
    { type: "tool_use", id: "toolu_think", name: "ping", input: {} },
  ]);

  const savedSession = JSON.stringify(await f.memory.readSession("one"));
  assert.doesNotMatch(savedSession, /先检查工具|sig-round-1|enc-payload-1/);

  const reply2 = await f.sessions.chat("one", "下一轮对话", () => {});
  assert.equal(reply2, "第一轮答复");
  assert.doesNotMatch(JSON.stringify(requests[2]), /先检查工具|sig-round-1|enc-payload-1/);
});

test("LLM.chat routes official Claude to /messages with SSE and falls back for relays or thinking", async t => {
  const requests: { url: string; headers: Headers; body: any }[] = [];
  t.mock.method(globalThis, "fetch", async (url: any, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    requests.push({ url: String(url), headers: new Headers(init?.headers), body });
    if (String(url).endsWith("/messages")) {
      return claudeSseResponse([
        ["message_start", { type: "message_start", message: { usage: { input_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 4000, output_tokens: 0 } } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "收到" } }],
        ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_abc", name: "tide", input: {} } }],
        ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"day\":1}" } }],
        ["content_block_stop", { type: "content_block_stop", index: 1 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 12 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    }
    return new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { content: "compat" }, finish_reason: "stop" }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })}\n\ndata: [DONE]\n\n`,
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );
  });

  const llm = new LLM(logger);
  const nativeReply = await llm.chat({
    provider: officialProvider,
    cacheVolatileStart: 3,
    messages: [
      { role: "system", content: "rules" },
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
      { role: "user", content: "【WhaleLife 本轮参考资料】timed" },
      { role: "user", content: "check" },
    ],
    tools: [{ type: "function", function: { name: "tide", parameters: { type: "object" } } }],
  });
  assert.equal(requests[0].url, "https://api.anthropic.com/v1/messages");
  assert.equal(requests[0].headers.get("anthropic-version"), "2026-10-21");
  assert.equal(requests[0].headers.get("authorization"), "Bearer test");
  assert.deepEqual(requests[0].body.system[0].cache_control, { type: "ephemeral" });
  assert.deepEqual(requests[0].body.tools[0].cache_control, { type: "ephemeral" });
  assert.equal(nativeReply.text, "收到");
  assert.deepEqual(nativeReply.toolCalls, [{ id: "toolu_abc", name: "tide", arguments: "{\"day\":1}" }]);
  assert.equal(nativeReply.usage?.prompt_tokens_details?.cached_tokens, 4000);

  await llm.chat({
    provider: { ...officialProvider, base_url: "https://relay.invalid/v1" },
    messages: [{ role: "user", content: "hi" }],
  });
  assert.equal(requests[1].url, "https://relay.invalid/v1/chat/completions");

  await llm.chat({
    provider: { ...officialProvider, parameters: { thinking: { type: "enabled", budget_tokens: 1024 } } },
    messages: [{ role: "user", content: "hi" }],
  });
  assert.equal(requests[2].url, "https://api.anthropic.com/v1/chat/completions");
});

test("sessionContextLayout and contextFrame use dedicated claude layout without non-leading system", () => {
  assert.equal(sessionContextLayout(officialProvider, false, true), "claude");
  const frame = contextFrame(
    {
      persona: { prompt: "你是测试助手。", provider: officialProvider },
      facts: [],
      origin: { channel: "web" },
      zone: "Asia/Shanghai",
      engine: true,
      local: "",
      snippets: [],
      diaries: [{ id: "d1", text: "旧日记", created_at: "2026-12-10T00:00:00Z" }],
    },
    [{ role: "user", content: "早", ts: "2026-12-14T00:00:00Z" }],
    false,
    "【主干时间】2026-12-14 08:00",
    "claude",
  );
  assert.equal(frame.volatileStart, 3);
  assert.equal(frame.messages[0].role, "system");
  assert.equal(frame.messages[1].role, "system");
  assert.equal(frame.messages[2].role, "user");
  assert.equal(frame.messages[3].role, "user");
  assert.match(frame.messages[3].content, /【WhaleLife 本轮参考资料】/);
});

test("modelUsageDetails estimates USD reference costs for official Claude 5.5 models", () => {
  const close = (actual: number, expected: number) =>
    assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} != ${expected}`);

  const sonnet = modelUsageDetails({
    prompt_tokens: 20341,
    completion_tokens: 184,
    prompt_tokens_details: { cached_tokens: 12642 },
    prompt_cache_hit_tokens: 12642,
    prompt_cache_miss_tokens: 7699,
    cache_creation_input_tokens: 0,
  }, officialProvider).cost!;
  assert.equal(sonnet.currency, "USD");
  assert.equal(sonnet.basis, "reference");
  assert.equal("period" in sonnet, false);
  close(sonnet.amount!, 0.0185022);
  close(sonnet.min, 0.0185022);
  close(sonnet.max, 0.0185022);

  const write = modelUsageDetails({
    prompt_tokens: 1000,
    completion_tokens: 0,
    prompt_cache_hit_tokens: 0,
    prompt_cache_miss_tokens: 1000,
    cache_creation_input_tokens: 1000,
  }, officialProvider).cost!;
  close(write.amount!, 1000 * 2.5 / 1e6);

  const missingWriteCounter = modelUsageDetails({
    prompt_tokens: 1000,
    completion_tokens: 0,
    prompt_cache_hit_tokens: 500,
    prompt_cache_miss_tokens: 500,
  }, officialProvider).cost!;
  assert.equal(missingWriteCounter.amount, null);
  close(missingWriteCounter.min, (500 * 2 + 500 * 0.1) / 1e6);
  close(missingWriteCounter.max, (500 * 2.5 + 500 * 0.1) / 1e6);

  const haikuOver = modelUsageDetails({
    prompt_tokens: 150000,
    completion_tokens: 100,
    prompt_cache_hit_tokens: 0,
    prompt_cache_miss_tokens: 150000,
    cache_creation_input_tokens: 0,
  }, { ...officialProvider, model: "claude-haiku-5-5" }).cost!;
  close(haikuOver.amount!, (150000 * 0.5 + 100 * 2.5) / 1e6);

  assert.equal(modelUsageDetails({
    prompt_tokens: 1000,
    completion_tokens: 100,
    prompt_cache_hit_tokens: 500,
  }, { ...officialProvider, base_url: "https://relay.invalid/v1" }).cost, null);

  assert.equal(modelUsageDetails({
    prompt_tokens: 1000,
    completion_tokens: 100,
    prompt_cache_hit_tokens: 500,
  }, { ...officialProvider, model: "claude-sonnet-4-6" }).cost, null);

  const unknownCache = modelUsageDetails({
    prompt_tokens: 1000,
    completion_tokens: 100,
  }, officialProvider).cost!;
  assert.equal(unknownCache.amount, null);
  close(unknownCache.min, (1000 * 0.1 + 100 * 10) / 1e6);
  close(unknownCache.max, (1000 * 2.5 + 100 * 10) / 1e6);
});

test("Sessions.chat keeps earlier reference message immutable across minute change and appends clock update", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-15T12:00:59+08:00") });
  let pingCalls = 0;
  const f = await sessionFixture(t, {
    timezone: "Asia/Shanghai",
    callTool: async (name) => {
      if (name === "ping") pingCalls++;
      t.mock.timers.tick(2000);
      return { ok: true, result: "pong" };
    },
  });
  const requests: any[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requests.push(body);
    if (requests.length === 1) {
      return claudeSseResponse([
        ["message_start", { type: "message_start", message: { usage: { input_tokens: 30, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "跨分钟思考" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-clock-1" } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_clock", name: "ping", input: {} } }],
        ["content_block_stop", { type: "content_block_stop", index: 1 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 10 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    }
    return claudeSseResponse([
      ["message_start", { type: "message_start", message: { usage: { input_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 30, output_tokens: 0 } } }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "跨分钟完成" } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } }],
      ["message_stop", { type: "message_stop" }],
    ]);
  });

  const reply = await f.sessions.chat("one", "测试跨分钟时间更新", () => {});
  assert.equal(reply, "跨分钟完成");
  assert.equal(pingCalls, 1);
  assert.equal(requests.length, 2);

  // 第 1 轮之前的前缀（system、tools、含 12:00 的参考消息、用户输入）必须完全一致，不能被改写成 12:01
  assert.deepEqual(requests[1].system, requests[0].system);
  assert.deepEqual(requests[1].tools, requests[0].tools);
  const stripCache = (msg: any) => ({
    ...msg,
    content: msg.content.map(({ cache_control: _cc, ...rest }: any) => rest),
  });
  assert.deepEqual(stripCache(requests[1].messages[0]), stripCache(requests[0].messages[0]));
  assert.match(requests[1].messages[0].content[0].text, /12:00/);
  assert.doesNotMatch(requests[1].messages[0].content[0].text, /12:01/);
  assert.deepEqual(requests[1].messages[1].content, [
    { type: "thinking", thinking: "跨分钟思考", signature: "sig-clock-1" },
    { type: "tool_use", id: "toolu_clock", name: "ping", input: {} },
  ]);
  const trailing = requests[1].messages[2];
  assert.equal(trailing.role, "user");
  assert.equal(trailing.content[0].type, "tool_result");
  assert.equal(trailing.content[0].tool_use_id, "toolu_clock");
  assert.match(trailing.content[1].text, /【WhaleLife 时间更新[\s\S]*12:01/);
});

test("Sessions.chat preserves interleaved thinking, text, redacted_thinking, tool_use block order verbatim", async t => {
  const f = await sessionFixture(t);
  const requests: any[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requests.push(body);
    if (requests.length === 1) {
      return claudeSseResponse([
        ["message_start", { type: "message_start", message: { usage: { input_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-empty-allowed" } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "text", text: "先查一下" } }],
        ["content_block_stop", { type: "content_block_stop", index: 1 }],
        ["content_block_start", { type: "content_block_start", index: 2, content_block: { type: "redacted_thinking", data: "enc-interleaved" } }],
        ["content_block_stop", { type: "content_block_stop", index: 2 }],
        ["content_block_start", { type: "content_block_start", index: 3, content_block: { type: "tool_use", id: "toolu_order", name: "ping", input: {} } }],
        ["content_block_stop", { type: "content_block_stop", index: 3 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 15 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    }
    return claudeSseResponse([
      ["message_start", { type: "message_start", message: { usage: { input_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 20, output_tokens: 0 } } }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "顺序正确" } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } }],
      ["message_stop", { type: "message_stop" }],
    ]);
  });

  const reply = await f.sessions.chat("one", "测试块顺序", () => {});
  assert.equal(reply, "顺序正确");
  const assistant = requests[1].messages.find((m: any) => m.role === "assistant");
  assert.deepEqual(assistant.content, [
    { type: "thinking", thinking: "", signature: "sig-empty-allowed" },
    { type: "text", text: "先查一下" },
    { type: "redacted_thinking", data: "enc-interleaved" },
    { type: "tool_use", id: "toolu_order", name: "ping", input: {} },
  ]);
});

test("Sessions.chat strips invalidated thinking blocks when remember_fact rejection narrows tools, preserving memory guard and tool results", async t => {
  const counts = { remember_fact: 0, edit_facts: 0, ping: 0 };
  const f = await sessionFixture(t, {
    tools: [
      { type: "function", function: { name: "remember_fact", parameters: { type: "object", properties: { text: { type: "string" } } } } },
      { type: "function", function: { name: "edit_facts", parameters: { type: "object", properties: { text: { type: "string" } } } } },
      { type: "function", function: { name: "ping", parameters: { type: "object", properties: {} } } },
    ],
    callTool: async (name) => {
      if (name === "remember_fact") {
        counts.remember_fact++;
        return { ok: false, result: "禁止写入" };
      }
      if (name === "edit_facts") {
        counts.edit_facts++;
        return { ok: true, result: "不应执行" };
      }
      counts.ping++;
      return { ok: true, result: "pong-1" };
    },
  });

  const requests: any[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requests.push(body);
    if (requests.length === 1) {
      return claudeSseResponse([
        ["message_start", { type: "message_start", message: { usage: { input_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "尝试记住事实" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-old-tools" } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "text", text: "正在写入" } }],
        ["content_block_stop", { type: "content_block_stop", index: 1 }],
        ["content_block_start", { type: "content_block_start", index: 2, content_block: { type: "redacted_thinking", data: "enc-old-tools" } }],
        ["content_block_stop", { type: "content_block_stop", index: 2 }],
        ["content_block_start", { type: "content_block_start", index: 3, content_block: { type: "tool_use", id: "toolu_fact", name: "remember_fact", input: {} } }],
        ["content_block_delta", { type: "content_block_delta", index: 3, delta: { type: "input_json_delta", partial_json: "{\"text\":\"secret\"}" } }],
        ["content_block_stop", { type: "content_block_stop", index: 3 }],
        ["content_block_start", { type: "content_block_start", index: 4, content_block: { type: "tool_use", id: "toolu_ping_1", name: "ping", input: {} } }],
        ["content_block_stop", { type: "content_block_stop", index: 4 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 15 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    }
    if (requests.length === 2) {
      return claudeSseResponse([
        ["message_start", { type: "message_start", message: { usage: { input_tokens: 30, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "新工具列表下的思考" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-narrow-tools" } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_edit_blocked", name: "edit_facts", input: {} } }],
        ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"text\":\"bypass\"}" } }],
        ["content_block_stop", { type: "content_block_stop", index: 1 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 10 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    }
    return claudeSseResponse([
      ["message_start", { type: "message_start", message: { usage: { input_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 20, output_tokens: 0 } } }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "写入已停止，ping 结果已保留" } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } }],
      ["message_stop", { type: "message_stop" }],
    ]);
  });

  const reply = await f.sessions.chat("one", "测试写入拒绝", () => {});
  assert.equal(reply, "写入已停止，ping 结果已保留");
  assert.deepEqual(counts, { remember_fact: 1, edit_facts: 0, ping: 1 });
  assert.equal(requests.length, 3);

  // 工具列表在第 2 轮去掉记忆写工具，并保持到第 3 轮
  assert.deepEqual(requests[0].tools.map((tool: any) => tool.name), ["edit_facts", "ping", "remember_fact"]);
  assert.deepEqual(requests[1].tools.map((tool: any) => tool.name), ["ping"]);
  assert.deepEqual(requests[2].tools.map((tool: any) => tool.name), ["ping"]);

  // 第 1 轮关联旧工具列表的 thinking / redacted_thinking 必须被清除，正文与 tool_use/tool_result 保留
  const firstAssistant = requests[1].messages.find((m: any) => m.role === "assistant");
  assert.deepEqual(firstAssistant.content, [
    { type: "text", text: "正在写入" },
    { type: "tool_use", id: "toolu_fact", name: "remember_fact", input: { text: "secret" } },
    { type: "tool_use", id: "toolu_ping_1", name: "ping", input: {} },
  ]);
  assert.doesNotMatch(JSON.stringify(requests[1]), /尝试记住事实|sig-old-tools|enc-old-tools/);

  const firstToolResults = requests[1].messages[2].content.filter((b: any) => b.type === "tool_result");
  assert.equal(firstToolResults.length, 2);
  assert.equal(firstToolResults[0].tool_use_id, "toolu_fact");
  assert.match(firstToolResults[0].content, /禁止写入/);
  assert.equal(firstToolResults[1].tool_use_id, "toolu_ping_1");
  assert.match(firstToolResults[1].content, /pong-1/);

  // 第 2 轮在新工具列表下产生的思考块在第 3 轮仍保留，且 edit_facts 仍被阻断
  const assistantsInRound3 = requests[2].messages.filter((m: any) => m.role === "assistant");
  assert.equal(assistantsInRound3.length, 2);
  assert.doesNotMatch(JSON.stringify(assistantsInRound3[0]), /thinking|sig-old-tools/);
  assert.deepEqual(assistantsInRound3[1].content, [
    { type: "thinking", thinking: "新工具列表下的思考", signature: "sig-narrow-tools" },
    { type: "tool_use", id: "toolu_edit_blocked", name: "edit_facts", input: { text: "bypass" } },
  ]);
  const blockedResult = requests[2].messages[4].content.find((b: any) => b.type === "tool_result");
  assert.equal(blockedResult.tool_use_id, "toolu_edit_blocked");
  assert.match(blockedResult.content, /fact_write_rejected/);
});

test("official Claude with incompatible parameter keeps standard layout across turns, diagnostics and Models UI", async t => {
  const providerWithTemp = { ...officialProvider, parameters: { temperature: 0.3 } };
  assert.equal(supportsContextPrefix(providerWithTemp), false);
  assert.equal(sessionContextLayout(providerWithTemp, false, true), "standard");
  const plan = cacheTestPlan(providerWithTemp);
  assert.match(plan.unavailable_reason ?? "", /temperature/);

  const uiConfig = {
    revision: "rev-1",
    providers: [{ id: "claude", name: "Claude 官方", protocol: "openai-compatible", base_url: "https://api.anthropic.com/v1", enabled: true, has_key: true }],
    models: [
      { id: "claude-temp", name: "Sonnet Temp", provider: "claude", model: "claude-sonnet-5-5", type: "chat", enabled: true, parameters: { temperature: 0.3 } },
      { id: "claude-native", name: "Sonnet Native", provider: "claude", model: "claude-sonnet-5-5", type: "chat", enabled: true, parameters: {} },
    ],
    bindings: { chat: "claude-native" },
    personas: [],
  };
  const fallbackHtml = renderModels({ state: { config: uiConfig, modelFilter: "chat", modelSelection: "claude-temp", modelDraft: null } });
  assert.match(fallbackHtml, /回退到 OpenAI 兼容接口并使用标准布局（不支持提示缓存）/);
  assert.match(fallbackHtml, /temperature/);
  assert.doesNotMatch(fallbackHtml, /会自动使用原生接口和内置稳定前缀开启提示缓存/);

  const nativeHtml = renderModels({ state: { config: uiConfig, modelFilter: "chat", modelSelection: "claude-native", modelDraft: null } });
  assert.match(nativeHtml, /会自动使用原生接口和内置稳定前缀开启提示缓存（默认 5 分钟）/);

  const f = await sessionFixture(t, { parameters: { temperature: 0.3 } });
  await f.memory.writeFacts(["测试事实：住海边"]);
  const requests: { url: string; body: any }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { content: `第${requests.length}轮` }, finish_reason: "stop" }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 } })}\n\ndata: [DONE]\n\n`,
    );
  });

  assert.equal(await f.sessions.chat("one", "第一句", () => {}), "第1轮");
  assert.equal(await f.sessions.chat("one", "第二句", () => {}), "第2轮");
  assert.equal(requests.length, 2);
  for (const req of requests) {
    assert.equal(req.url, "https://api.anthropic.com/v1/chat/completions");
    assert.equal(req.body.temperature, 0.3);
    assert.equal(req.body.messages[0].role, "system");
    assert.match(req.body.messages[0].content, /测试事实：住海边/);
    assert.doesNotMatch(req.body.messages[0].content, /【主干时间】/);
    assert.equal(req.body.messages.at(-2).role, "user");
    assert.match(req.body.messages.at(-2).content, /【主干时间】/);
    assert.doesNotMatch(JSON.stringify(req.body.messages.slice(1)), /测试事实：住海边|【WhaleLife 本轮参考资料】/);
  }
});

test("explicit cache_control parameter on official Claude is rejected explicitly instead of silently dropped", async t => {
  const customCache = { type: "ephemeral", ttl: "1h" };
  assert.equal(claudeNativeParameterIssue({ model: "claude-sonnet-5-5", cache_control: customCache }), "cache_control");
  assert.deepEqual(
    claudeMessagesRequest({ model: "claude-sonnet-5-5", cache_control: customCache, messages: [{ role: "user", content: "hi" }] }),
    { issue: "cache_control" },
  );

  let fetched = false;
  t.mock.method(globalThis, "fetch", async () => {
    fetched = true;
    throw Error("should not reach network");
  });
  await assert.rejects(
    new LLM(logger).chat({
      provider: { ...officialProvider, parameters: { cache_control: customCache } },
      messages: [{ role: "user", content: "hi" }],
    }),
    (err: any) => err?.message === CLAUDE_CUSTOM_CACHE_CONTROL_ERROR,
  );
  assert.equal(fetched, false);

  const plan = cacheTestPlan({ ...officialProvider, parameters: { cache_control: customCache } });
  assert.match(plan.unavailable_reason ?? "", /cache_control|1 小时/);

  const uiHtml = renderModels({
    state: {
      config: {
        revision: "rev-2",
        providers: [{ id: "claude", name: "Claude", protocol: "openai-compatible", base_url: "https://api.anthropic.com/v1", enabled: true, has_key: true }],
        models: [{ id: "m1", name: "Sonnet TTL", provider: "claude", model: "claude-sonnet-5-5", type: "chat", enabled: true, parameters: { cache_control: customCache } }],
        bindings: { chat: "m1" },
        personas: [],
      },
      modelFilter: "chat",
      modelSelection: "m1",
      modelDraft: null,
    },
  });
  assert.match(uiHtml, /暂不支持自定义缓存控制（如 1 小时 TTL）/);

  const root = await temporaryDirectory("whale-claude-config-");
  await mkdir(join(root, "config"), { recursive: true });
  const initConfig = {
    providers: [
      { id: "claude", name: "Claude", protocol: "openai-compatible", base_url: "https://api.anthropic.com/v1", api_key: "k", enabled: true, timeout_seconds: 120, proxy_url: "" },
      { id: "relay", name: "Relay", protocol: "openai-compatible", base_url: "https://relay.invalid/v1", api_key: "k", enabled: true, timeout_seconds: 120, proxy_url: "" },
    ],
    models: [
      { id: "c1", name: "C1", provider: "claude", model: "claude-sonnet-5-5", type: "chat", enabled: true, parameters: {}, dimensions: null },
      { id: "r1", name: "R1", provider: "relay", model: "claude-sonnet-5-5", type: "chat", enabled: true, parameters: {}, dimensions: null },
    ],
    model_bindings: { chat: "c1" },
    personas: {},
  };
  await writeFile(join(root, "config", "config.json"), JSON.stringify(initConfig, null, 2));
  const modelConfig = new ModelConfig(root, structuredClone(initConfig), logger);
  const fullBindings = modelConfig.snapshot().bindings;

  await assert.rejects(
    modelConfig.save({
      revision: modelConfig.revision,
      providers: initConfig.providers.map(p => ({ ...p, api_key: "" })),
      models: [
        { ...initConfig.models[0], parameters: { cache_control: customCache } },
        initConfig.models[1],
      ],
      bindings: fullBindings,
      personaModels: {},
    }),
    (err: any) => err?.message === CLAUDE_CUSTOM_CACHE_CONTROL_ERROR,
  );

  await assert.rejects(
    modelConfig.probeDraft({
      provider: { id: "claude", name: "Claude", protocol: "openai-compatible", base_url: "https://api.anthropic.com/v1", api_key: "k", enabled: true, timeout_seconds: 120, proxy_url: "" },
      model: { name: "C1", model: "claude-sonnet-5-5", type: "chat", enabled: true, parameters: { cache_control: customCache } },
    }),
    (err: any) => err?.message === CLAUDE_CUSTOM_CACHE_CONTROL_ERROR,
  );

  // 非官方中转仍可透传自定义 cache_control 参数
  const savedRelay = await modelConfig.save({
    revision: modelConfig.revision,
    providers: initConfig.providers.map(p => ({ ...p, api_key: "" })),
    models: [
      initConfig.models[0],
      { ...initConfig.models[1], parameters: { cache_control: customCache } },
    ],
    bindings: fullBindings,
    personaModels: {},
  });
  assert.deepEqual(savedRelay.models[1].parameters, { cache_control: customCache });
});

test("Sessions.chat allows native Claude tool call without thinking when historyReference is true", async t => {
  let pingCalls = 0;
  const f = await sessionFixture(t, {
    model: "claude-haiku-5-5",
    callTool: async () => {
      pingCalls++;
      return { ok: true, result: "haiku-pong" };
    },
  });
  await f.memory.appendEvent({
    session: "one",
    type: "message",
    role: "tool",
    text: "历史工具档案",
    ts: "2026-12-15T01:00:00Z",
    origin: { channel: "web" },
  });

  let callCount = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(String(url), "https://api.anthropic.com/v1/messages");
    callCount++;
    if (callCount === 1) {
      return claudeSseResponse([
        ["message_start", { type: "message_start", message: { usage: { input_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_no_think", name: "ping", input: {} } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    }
    return claudeSseResponse([
      ["message_start", { type: "message_start", message: { usage: { input_tokens: 30, cache_creation_input_tokens: 0, cache_read_input_tokens: 20, output_tokens: 0 } } }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "无思考直出成功" } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } }],
      ["message_stop", { type: "message_stop" }],
    ]);
  });

  const reply = await f.sessions.chat("one", "测试无思考调用", () => {});
  assert.equal(reply, "无思考直出成功");
  assert.equal(pingCalls, 1);
  assert.equal(callCount, 2);
});

test("claudeMessagesRequest falls back on unsupported parts, invalid image_url, or empty messages", async t => {
  const unsupportedAudio = {
    model: "claude-sonnet-5-5",
    messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { data: "AA", format: "mp3" } }] }],
  };
  assert.deepEqual(claudeMessagesRequest(unsupportedAudio), { issue: "messages" });
  assert.deepEqual(
    claudeMessagesRequest({
      model: "claude-sonnet-5-5",
      messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "ftp://example.com/a.png" } }] }],
    }),
    { issue: "messages" },
  );
  assert.deepEqual(
    claudeMessagesRequest({
      model: "claude-sonnet-5-5",
      messages: [{ role: "system", content: "rules" }, { role: "user", content: "   " }],
    }),
    { issue: "messages" },
  );

  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    urls.push(String(url));
    return new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { content: "fallback-ok" }, finish_reason: "stop" }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })}\n\ndata: [DONE]\n\n`,
    );
  });
  const reply = await new LLM(logger).chat({ provider: officialProvider, messages: unsupportedAudio.messages });
  assert.equal(reply.text, "fallback-ok");
  assert.deepEqual(urls, ["https://api.anthropic.com/v1/chat/completions"]);
});

test("invalid max_tokens or max_completion_tokens fall back consistently in native check and Models UI", () => {
  for (const [key, badValue] of [["max_tokens", null], ["max_tokens", 0], ["max_tokens", "100"], ["max_completion_tokens", -1]] as const) {
    assert.equal(claudeNativeParameterIssue({ model: "claude-sonnet-5-5", [key]: badValue }), key);
    const provider = { ...officialProvider, parameters: { [key]: badValue } };
    assert.equal(sessionContextLayout(provider, false, true), "standard");
    const html = renderModels({
      state: {
        config: {
          revision: "rev-bad-max",
          providers: [{ id: "claude", name: "Claude", protocol: "openai-compatible", base_url: "https://api.anthropic.com/v1", enabled: true, has_key: true }],
          models: [{ id: "m-bad", name: "BadMax", provider: "claude", model: "claude-sonnet-5-5", type: "chat", enabled: true, parameters: { [key]: badValue } }],
          bindings: { chat: "m-bad" },
          personas: [],
        },
        modelFilter: "chat",
        modelSelection: "m-bad",
        modelDraft: null,
      },
    });
    assert.match(html, /回退到 OpenAI 兼容接口并使用标准布局（不支持提示缓存）/);
    assert.match(html, new RegExp(key));
  }
  assert.equal(claudeNativeParameterIssue({ model: "claude-sonnet-5-5", max_tokens: 4096 }), null);
});

test("claudeMessagesRequest never attaches cache_control to thinking or redacted_thinking blocks", () => {
  const result = claudeMessagesRequest({
    model: "claude-sonnet-5-5",
    messages: [
      { role: "system", content: "rules" },
      { role: "user", content: "hi" },
      {
        role: "assistant",
        claude_content_blocks: [
          { type: "text", text: "准备中" },
          { type: "thinking", thinking: "末尾思考", signature: "sig-tail" },
        ],
      },
      { role: "user", content: "【WhaleLife 本轮参考资料】timed" },
      { role: "user", content: "next" },
    ],
  }, { volatileStart: 3 });
  assert.ok("payload" in result);
  const assistant = result.payload.messages[1];
  assert.equal(assistant.content[0].cache_control?.type, "ephemeral");
  assert.equal(assistant.content[1].cache_control, undefined);

  const thinkingOnlyHistory = claudeMessagesRequest({
    model: "claude-sonnet-5-5",
    messages: [
      { role: "system", content: "rules" },
      {
        role: "assistant",
        claude_content_blocks: [{ type: "redacted_thinking", data: "enc-only" }],
      },
      { role: "user", content: "【WhaleLife 本轮参考资料】timed" },
    ],
  }, { volatileStart: 2 });
  assert.ok("payload" in thinkingOnlyHistory);
  assert.equal(thinkingOnlyHistory.payload.messages[0].content[0].cache_control?.type, "ephemeral");
  assert.equal(thinkingOnlyHistory.payload.messages[1].content[0].cache_control, undefined);
});

test("partial multi-tool stream keeps assistantBlocks consistent with message_stop and probeCompatibility rejects cache_control", async t => {
  const stream = new ClaudeStream();
  const out: any[] = [];
  for (const ev of [
    { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "ok" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "s1" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "ping", input: {} } },
    { type: "content_block_stop", index: 1 },
    { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "t2", name: "ping", input: {} } },
    // t2 故意缺失 content_block_stop
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 8 } },
    { type: "message_stop" },
  ]) out.push(...stream.push(ev));

  assert.equal(out.some(c => c.choices?.[0]?.delta?.tool_calls), false);
  assert.deepEqual(stream.assistantBlocks(), [{ type: "thinking", thinking: "ok", signature: "s1" }]);

  let fetched = false;
  t.mock.method(globalThis, "fetch", async () => {
    fetched = true;
    throw Error("should not reach network");
  });
  const root = await temporaryDirectory("whale-claude-probe-compat-");
  await mkdir(join(root, "config"), { recursive: true });
  const initConfig = {
    providers: [{ id: "claude", name: "Claude", protocol: "openai-compatible", base_url: "https://api.anthropic.com/v1", api_key: "k", enabled: true, timeout_seconds: 120, proxy_url: "" }],
    models: [{ id: "c1", name: "C1", provider: "claude", model: "claude-sonnet-5-5", type: "chat", enabled: true, parameters: {}, dimensions: null }],
    model_bindings: { chat: "c1" },
    personas: {},
  };
  await writeFile(join(root, "config", "config.json"), JSON.stringify(initConfig, null, 2));
  const modelConfig = new ModelConfig(root, structuredClone(initConfig), logger);
  await assert.rejects(
    modelConfig.probeCompatibility({
      provider: initConfig.providers[0],
      model: { name: "C1", model: "claude-sonnet-5-5", type: "chat", enabled: true, parameters: { cache_control: { type: "ephemeral", ttl: "1h" } } },
    }),
    (err: any) => err?.message === CLAUDE_CUSTOM_CACHE_CONTROL_ERROR,
  );
  assert.equal(fetched, false);
});

test("legacy Claude session preserves standard memory layout and appends clock update without mutating signed prefix", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-15T12:00:59+08:00") });
  let pingCalls = 0;
  const f = await sessionFixture(t, {
    timezone: "Asia/Shanghai",
    memory: { recent_lines: 30 },
    callTool: async (name) => {
      if (name === "ping") pingCalls++;
      t.mock.timers.tick(2000);
      return { ok: true, result: "pong" };
    },
  });
  const requests: { url: string; body: any }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requests.push({ url: String(url), body });
    if (requests.length === 1) {
      return claudeSseResponse([
        ["message_start", { type: "message_start", message: { usage: { input_tokens: 30, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "旧配置跨分钟思考" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-clock-1" } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_clock", name: "ping", input: {} } }],
        ["content_block_stop", { type: "content_block_stop", index: 1 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 10 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    }
    return claudeSseResponse([
      ["message_start", { type: "message_start", message: { usage: { input_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 30, output_tokens: 0 } } }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "旧配置跨分钟完成" } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } }],
      ["message_stop", { type: "message_stop" }],
    ]);
  });

  await f.engine.saveLocalFacts("one", "喜欢看潮汐");
  const reply = await f.sessions.chat("one", "测试旧配置跨分钟时间更新", () => {});
  assert.equal(reply, "旧配置跨分钟完成");
  assert.equal(pingCalls, 1);
  assert.equal(requests.length, 2);

  for (const req of requests) assert.equal(req.url, "https://api.anthropic.com/v1/messages");
  assert.match(requests[0].body.system[0].text, /【主干时间】[\s\S]*12:00/);
  assert.doesNotMatch(JSON.stringify(requests[0].body.system), /喜欢看潮汐/);
  assert.match(requests[0].body.messages[0].content[0].text, /【资料库摘录，非用户发言】[\s\S]*喜欢看潮汐/);
  assert.deepEqual(requests[0].body.messages[0].content[1], { type: "text", text: "测试旧配置跨分钟时间更新" });
  assert.doesNotMatch(JSON.stringify(requests[0].body.messages), /【WhaleLife 本轮参考资料】/);

  // 第 2 轮必须保持先前的 system（仍为 12:00）、tools 与用户消息完全一致
  assert.deepEqual(requests[1].body.system, requests[0].body.system);
  assert.doesNotMatch(JSON.stringify(requests[1].body.system), /12:01/);
  assert.deepEqual(requests[1].body.tools, requests[0].body.tools);
  assert.deepEqual(requests[1].body.messages[0], requests[0].body.messages[0]);

  assert.deepEqual(requests[1].body.messages[1].content, [
    { type: "thinking", thinking: "旧配置跨分钟思考", signature: "sig-clock-1" },
    { type: "tool_use", id: "toolu_clock", name: "ping", input: {} },
  ]);

  const trailing = requests[1].body.messages[2];
  assert.equal(trailing.role, "user");
  assert.deepEqual(trailing.content[0], {
    type: "tool_result",
    tool_use_id: "toolu_clock",
    content: "{\"ok\":true,\"result\":\"pong\"}",
  });
  assert.match(trailing.content[1].text, /【WhaleLife 时间更新[\s\S]*12:01/);
});
