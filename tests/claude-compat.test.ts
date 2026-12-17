/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cacheTestPlan, runCacheProbe } from "../core/cache-probe.ts";
import { isOfficialClaude, isOfficialClaudeEndpoint } from "../core/claude-compat.ts";
import { LLM } from "../core/llm.ts";
import { withModelResponse } from "../core/model-http.ts";
import { modelUsageDetails } from "../core/model-usage.ts";

const base = "https://api.anthropic.com/v1";
const connection = { protocol: "openai-compatible", base_url: base, api_key: "synthetic-claude-key" };
const provider = { ...connection, model: "claude-test" };
const relay = { ...provider, base_url: "https://relay.invalid/v1" };
const logger: any = { info() {}, error() {} };

test("Claude recognition requires the official compatible endpoint and a Claude model", () => {
  assert.equal(isOfficialClaudeEndpoint(connection), true);
  assert.equal(isOfficialClaude(connection), false);
  assert.equal(isOfficialClaude(provider), true);
  assert.equal(isOfficialClaude({ base_url: base + "/", model: provider.model }), true);
  for (const model of ["other", "claude-", "anthropic/claude-test"])
    assert.equal(isOfficialClaude({ ...provider, model }), false);
  for (const base_url of [
    relay.base_url, "http://api.anthropic.com/v1", "https://api.anthropic.com.invalid/v1",
    "https://api.anthropic.com:8443/v1", "https://user@api.anthropic.com/v1",
    base + "/messages", base + "?route=test", base + "#fragment", "invalid",
  ]) assert.equal(isOfficialClaudeEndpoint({ ...connection, base_url }), false, base_url);
  assert.equal(isOfficialClaudeEndpoint({ ...connection, protocol: "custom" }), false);
});

test("only the official model list receives the native version header with existing bearer auth", async t => {
  const requests: RequestInit[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    requests.push(init);
    return Response.json({ data: [{ id: provider.model }] });
  });
  for (const service of [connection, relay])
    await withModelResponse(service, "/models", undefined, response => response.json());
  assert.equal(requests.length, 2);
  for (const [index, request] of requests.entries()) {
    const headers = new Headers(request.headers);
    assert.equal(request.method, "GET");
    assert.equal(headers.get("authorization"), "Bearer " + connection.api_key);
    assert.equal(headers.has("x-api-key"), false);
    assert.equal(headers.get("anthropic-version"), index === 0 ? "2026-10-21" : null);
  }
});

test("Claude chat preserves streaming usage, output options and tool calls on the compatible API", async t => {
  const requests: { url: string; headers: Headers; body: any }[] = [];
  const usage = { prompt_tokens: 21, completion_tokens: 7, total_tokens: 28 };
  const tools = [{ type: "function", function: { name: "tide", parameters: { type: "object" } } }];
  const messages = [{ role: "user", content: "检查潮汐" }];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
    const deltas = requests.length === 1 ? [
      { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "tide", arguments: "{" } }] },
      { tool_calls: [{ index: 0, function: { arguments: "}" } }] },
    ] : [{ content: "涨潮" }];
    const frames = deltas.map(delta => "data: " + JSON.stringify({ choices: [{ delta }] }));
    frames.push("data: " + JSON.stringify({ choices: [], usage }), "data: [DONE]");
    return new Response(frames.join("\n\n"));
  });
  const compatProvider = { ...provider, parameters: { thinking: { type: "enabled", budget_tokens: 1024 } } };
  const llm = new LLM(logger);
  const first = await llm.chat({ provider: compatProvider, messages, tools });
  assert.deepEqual(first.toolCalls, [{ id: "call_1", name: "tide", arguments: "{}" }]);
  assert.deepEqual(first.usage, usage);
  assert.equal(modelUsageDetails(first.usage, compatProvider).cache.hit_tokens, null);
  assert.equal(requests[0].url, base + "/chat/completions");
  assert.equal(requests[0].headers.has("anthropic-version"), false);
  assert.deepEqual(requests[0].body, {
    thinking: { type: "enabled", budget_tokens: 1024 },
    model: provider.model, messages, stream: true, stream_options: { include_usage: true }, tools,
  });

  const followup = [...messages, { role: "assistant", content: "", tool_calls: [
    { id: "call_1", type: "function", function: { name: "tide", arguments: "{}" } },
  ] }, { role: "tool", tool_call_id: "call_1", content: "涨潮" }];
  const next = await llm.chat({ provider: compatProvider, tools, messages: followup, max_tokens: 256 });
  assert.equal(next.text, "涨潮");
  assert.equal(requests[1].body.max_tokens, 256);
  assert.deepEqual(requests[1].body.messages, followup);
});

test("Claude compatibility disables paid cache tests when falling back to compatible API without changing relay models", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected API call"); });
  const fallback = { ...provider, parameters: { thinking: { type: "enabled", budget_tokens: 100 } } };
  assert.ok(cacheTestPlan(fallback).unavailable_reason);
  assert.equal(cacheTestPlan(relay).unavailable_reason, null);
  const result = await runCacheProbe({ provider: fallback, logger });
  assert.equal(result.requests, 0);
  assert.equal(fetch.mock.callCount(), 0);
});
