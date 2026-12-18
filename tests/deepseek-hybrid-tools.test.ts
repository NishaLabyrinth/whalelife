/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { LLM } from "../core/llm.ts";
import { Memory } from "../core/memory.ts";
import { MemoryEngine } from "../core/memory-engine.ts";
import { registerMemoryTools } from "../core/memory-tools.ts";
import { personaIdentity } from "../core/persona.ts";
import type { ChatMessage, ModelTool } from "../core/plugin-api.ts";
import { Sessions } from "../core/session.ts";
import { Tools } from "../core/tools.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const session = "one", external = "TEMP_SYNTHETIC_RESULT";
const call = (id: string, name: string, args = {}) => ({
  id, type: "function" as const, function: { name, arguments: JSON.stringify(args) },
});
type RequestBody = { model: string; thinking: unknown; reasoning_effort: string; messages: ChatMessage[]; tools: ModelTool[] };
type Delta = Pick<ChatMessage, "reasoning_content" | "tool_calls"> & { content?: string };
const names = (request: RequestBody) => request.tools.map(tool => tool.function.name);

async function fixture(t: TestContext, replies: Delta[]) {
  const root = await temporaryDirectory("whale-deepseek-hybrid-tools-");
  const logger: any = { info() {}, warn() {}, error() {} };
  const memory = new Memory(join(root, "memory"), logger), engine = new MemoryEngine(memory);
  const tools = new Tools(logger), executed: string[] = [], requests: RequestBody[] = [];
  const config = {
    providers: [{ id: "test", protocol: "openai-compatible", base_url: "https://api.deepseek.com" }],
    models: [{ id: "chat", provider: "test", model: "deepseek-flash", type: "chat", enabled: true,
      context_window: 100000, parameters: { thinking: { type: "enabled" }, reasoning_effort: "high" } }],
    model_bindings: { chat: "chat" }, personas: { p: { name: "鲸", file: "p.md", model: "chat" } },
    channels: { web: { persona: "p", permission: "full" } }, memory: { diary_enabled: false },
  };
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    const reply = replies[requests.length];
    requests.push(JSON.parse(String(init.body)));
    assert.ok(reply, "unexpected extra request");
    const delta = { ...reply, tool_calls: reply.tool_calls?.map((item, index) => ({ index, ...item })) };
    const frame = { choices: [{ delta, finish_reason: reply.tool_calls ? "tool_calls" : "stop" }],
      usage: { prompt_tokens: 41, completion_tokens: 13, completion_tokens_details: { reasoning_tokens: 4 } } };
    return new Response("data: " + JSON.stringify(frame) + "\n\ndata: [DONE]\n\n");
  });
  const sessions = new Sessions(root, config, { memory, memoryEngine: engine, tools, logger, llm: new LLM(logger) });
  t.after(async () => { await sessions.close(); await memory.queue; });
  await memory.init();
  await writeFile(join(root, "p.md"), "仅供测试的人格。");
  await memory.saveSessionMeta(session, {});
  const source = { session, type: "message", channel: "web", account: "local", peer: session,
    timezone: "Asia/Shanghai", ...await personaIdentity(root, config, "p") };
  await memory.appendEvent({ ...source, role: "user", origin: { channel: "web", action: "接收消息" },
    text: "上次的问题", ts: "2026-11-01T10:00:00Z" });
  await memory.appendEvent({ ...source, role: "assistant", origin: { channel: "web", action: "生成回复" },
    text: "上次的回答", ts: "2026-11-01T10:00:01Z" });
  registerMemoryTools(tools, engine);
  tools.registerTransient({ owner: "probe", name: "temporary_read", description: "读取临时资料", schema: {},
    run() { executed.push("read"); return { content: external, receipt: null }; } });
  tools.register({ owner: "probe", name: "finish_action", description: "确认", schema: {},
    run() { executed.push("finish"); return "已确认"; } });
  return { memory, engine, requests, executed, chat: (text: string) => sessions.chat(session, text, () => {}) };
}

function assertHistory(request: RequestBody) {
  assert.equal(request.model, "deepseek-flash");
  assert.deepEqual(request.thinking, { type: "enabled" });
  assert.equal(request.reasoning_effort, "high");
  assert.ok(names(request).includes("finish_action"));
  const history = request.messages.filter(row => /上次的问题|上次的回答/.test(String(row.content)));
  assert.deepEqual(history.map(row => row.role), ["user", "assistant"]);
  assert.match(String(history[0].content), /上次的问题/);
  assert.match(String(history[1].content), /上次的回答/);
  assert.ok(history.every(row => !Object.hasOwn(row, "reasoning_content") && !Object.hasOwn(row, "tool_calls")));
}

test("official DeepSeek still rejects missing reasoning before executing tools with native history", async t => {
  const f = await fixture(t, [{ tool_calls: [call("missing", "finish_action")] }]);
  await assert.rejects(f.chat("确认结果"), /缺少 reasoning_content/);
  assert.deepEqual(f.executed, []);
  assert.equal(f.requests.length, 1);
  assert.equal((await f.memory.readSession(session)).some(row => row.type === "tool"), false);
  assertHistory(f.requests[0]);
});

for (const sameBatch of [true, false]) test(
  `official DeepSeek preserves tool reasoning and blocks fact writes ${sameBatch ? "in the same batch" : "in a later batch"}`,
  async t => {
    const first = [call("read", "temporary_read")];
    // The first write is already protected even when it precedes the temporary read.
    if (sameBatch) first.unshift(call("early", "remember_fact", { text: "TEMP_EARLY" }));
    const second = [call("late", "edit_facts", { text: external }), call("finish", "finish_action")];
    const f = await fixture(t, [
      { reasoning_content: "PRIVATE_FIRST", tool_calls: first },
      { reasoning_content: "PRIVATE_SECOND", tool_calls: second },
      { reasoning_content: "PRIVATE_FINAL", content: "确认完成" },
      { reasoning_content: "PRIVATE_NEXT", tool_calls: [call("save", "remember_fact", { text: "喜欢蓝色" })] },
      { content: "已记住" },
    ]);
    assert.equal(await f.chat("查资料并确认"), "确认完成");
    assert.deepEqual(f.executed, ["read", "finish"]);
    assert.equal((await f.engine.localFacts(session)).text, "");
    assert.equal(f.requests.length, 3);
    const [initial, middle, final] = f.requests;
    const available = names(initial);
    assert.ok(available.includes("remember_fact") && available.includes("edit_facts"));
    const restricted = available.filter(name => name !== "remember_fact" && name !== "edit_facts");
    assert.deepEqual(names(middle), sameBatch ? restricted : available);
    assert.deepEqual(names(final), restricted);
    const steps = final.messages.slice(initial.messages.length);
    assert.deepEqual(middle.messages.slice(initial.messages.length), steps.slice(0, first.length + 1));
    assert.deepEqual(steps.map(row => row.role === "tool" ? row.tool_call_id : row), [
      { role: "assistant", content: null, reasoning_content: "PRIVATE_FIRST", tool_calls: first },
      ...first.map(item => item.id),
      { role: "assistant", content: null, reasoning_content: "PRIVATE_SECOND", tool_calls: second },
      ...second.map(item => item.id),
    ]);
    const result = (id: string) => JSON.parse(String(steps.find(row => row.tool_call_id === id)?.content));
    if (sameBatch) {
      assert.equal(result("early").ok, false);
      assert.equal(result("late").executed, false);
      assert.equal(result("late").reason, "fact_write_rejected");
    }
    assert.equal(result("late").ok, false);
    assert.deepEqual(result("read"), { ok: true, result: external });
    assert.deepEqual(result("finish"), { ok: true, result: "已确认" });
    assert.equal(await f.chat("记住我喜欢蓝色"), "已记住");
    assert.equal(f.requests.length, 5);
    assert.deepEqual(names(f.requests[3]), available);
    assert.equal((await f.engine.localFacts(session)).text, "喜欢蓝色");
    const rows = await f.memory.readSession(session);
    assert.doesNotMatch(JSON.stringify([rows, await f.engine.state(session)]), /PRIVATE_|TEMP_/);
    const next = f.requests[3].messages;
    assert.doesNotMatch(JSON.stringify(next), /PRIVATE_|TEMP_/);
    assert.ok(next.every(row => row.role !== "tool" && !row.tool_calls && !Object.hasOwn(row, "reasoning_content")));
    assert.ok(next.some(row => row.role === "assistant" && String(row.content).includes("确认完成")));
    f.requests.forEach(assertHistory);
  });
