/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Channels } from "../core/channels.ts";
import { ChannelReceipts } from "../core/channel-receipts.ts";
import { Sessions } from "../core/session.ts";
import { Memory } from "../core/memory.ts";
import { MemoryEngine } from "../core/memory-engine.ts";
import { MemoryAdmin } from "../core/memory-admin.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const oldLimit = 8 * 1024 * 1024;
const input = (messageId: string, peer = "peer0") => ({
  peer, sender: "sender", messageId, text: messageId + "合成输入".repeat(24),
});
const reply = (id: string) => id + "合成回复".repeat(22);

// Build a v2 index directly, without requiring thousands of model/transport calls.
// Do not mirror the receipts in episodes: an interrupted append must not defeat deduplication.
async function seedLegacy(memory: Memory) {
  const path = join(memory.root, "index.json");
  const routes: Record<string, unknown> = {};
  for (let i = 0; i < 12; i++) {
    const sessionId = "s" + i;
    await memory.appendEvent({ type: "message", session: sessionId, role: "user", text: "seed" });
    if (i >= 9) continue;
    const binding = { channel: "mock", account: "one", peer: "peer" + i, owner: "archive-test" };
    const key = hash(binding.channel, binding.account, binding.peer);
    await memory.saveSessionMeta(sessionId, { channel_bindings: { [key]: binding } });
    const receipts: Record<string, unknown> = {};
    routes[key] = { ...binding, sessionId, receipts };
    for (let n = 0; n < (i === 0 ? 4761 : 199); n++) {
      const id = "old-" + n;
      const message = input(id, binding.peer);
      const leader = n === 1 ? "old-0" : id;
      const status = n === 1 || n === 2 ? "pending" : n === 3 ? "delivering" : "sent";
      receipts[hash(id, "in")] = { sessionId, receipt: {
        type: "channel_receipt", channel_key: key, external_message_id: id, direction: "in", status,
        input_sender: message.sender, input_text: message.text, fingerprint: hash(message.sender, message.text),
        delivery_id: "delivery_" + hash(key, leader, "in"), group_id: "turn_" + hash(key, leader),
        received_at: "2026-12-01T00:00:00.000Z",
        ...(n === 1 && { group_message_id: leader }),
        ...(status !== "pending" && { text: reply(id) }),
      } };
    }
  }
  const index = JSON.parse(await readFile(path, "utf8"));
  const raw = JSON.stringify({ ...index, version: 2, channel_routes: routes }, null, 2);
  assert.ok(Buffer.byteLength(raw) > oldLimit);
  await writeFile(path, raw);
}

test("large legacy receipts survive restart, retry, rebinding and old/new backup restore without replay", async t => {
  const root = await temporaryDirectory("whale-channel-large-");
  const logger: any = { info() {}, warn() {}, error() {} };
  await writeFile(join(root, "a.md"), "测试人格");
  const config = {
    providers: [{ id: "fake", model: "test", base_url: "https://unused.invalid/v1" }],
    personas: { a: { name: "A", file: "a.md", provider: "fake", permission: "off" } },
    channels: { mock: { persona: "a" }, web: { persona: "a" } },
    memory: { budget_tokens: 6000 },
  };
  const calls = { models: 0, tools: 0 };
  const deliveries: { deliveryId: string; text: string }[] = [];
  async function start() {
    const memory = new Memory(join(root, "memory"), logger);
    await memory.init();
    const engine = new MemoryEngine(memory);
    const sessions = new Sessions(root, config, {
      memory, memoryEngine: engine, logger,
      llm: { chat: async () => ++calls.models === 1
        ? { text: "", toolCalls: [{ id: "t1", name: "inspect", arguments: "{}" }] }
        : { text: "已执行", toolCalls: [] } },
      tools: {
        list: () => [{ type: "function", function: { name: "inspect", parameters: { type: "object" } } }],
        call: async () => { calls.tools++; return { ok: true, result: "done" }; },
      },
    });
    const channels = new Channels(memory, sessions, config);
    const close = async () => { await channels.close(); await sessions.close(); };
    t.after(close);
    const handle = channels.register({ id: "mock", account: "one", permission: "full",
      send: async ({ deliveryId, text }) => {
        deliveries.push({ deliveryId, text });
        if (deliveries.length === 1) throw Error("offline");
      },
    }, "archive-test");
    return { memory, handle, close, admin: new MemoryAdmin(memory, sessions, logger) };
  }

  const legacy = await start();
  await seedLegacy(legacy.memory);
  const before = await legacy.admin.backup();
  assert.ok((await stat(join(legacy.admin.backupRoot, before.id, "data", "index.json"))).size > oldLimit);
  await legacy.close();
  const indexPath = join(legacy.memory.root, "index.json");
  let host = await start();
  assert.equal((await host.admin.catalog()).sessions.total, 12);
  assert.equal((await host.admin.session("s0", 0, 1)).items[0].text, "seed");
  assert.ok((await stat(indexPath)).size < 64 * 1024);
  const migrated = JSON.parse(await readFile(indexPath, "utf8"));
  await new ChannelReceipts(host.memory.root, migrated).expand();
  assert.deepEqual(migrated, JSON.parse(await readFile(join(legacy.admin.backupRoot, before.id, "data", "index.json"), "utf8")));

  async function checkLegacy(binding: string) {
    const { handle } = host;
    const leader = await handle.receive(input("old-0"));
    assert.equal(leader.sessionId, "s0");
    assert.equal(leader.duplicate, true);
    assert.equal(leader.status, "sent");
    assert.equal(leader.text, reply("old-0"));
    assert.deepEqual(await handle.receive(input("old-1")), { ...leader, messageId: "old-1" });
    assert.deepEqual(await handle.retry("peer0", "old-1"), { ...leader, messageId: "old-1" });
    assert.equal((await handle.receive(input("old-4760"))).text, reply("old-4760"));
    const other = await handle.receive(input("old-0", "peer8"));
    assert.equal(other.sessionId, "s8");
    assert.notEqual(other.deliveryId, leader.deliveryId);
    await assert.rejects(() => handle.receive({ ...input("old-0"), text: "changed" }), /不一致/);
    for (const id of ["old-2", "old-3"]) {
      const unknown = await handle.receive(input(id));
      assert.equal(unknown.duplicate, true);
      assert.equal(unknown.status, "uncertain");
      await assert.rejects(() => handle.retry("peer0", id), binding === "s0" ? /不能重放/ : /不能跨会话/);
    }
  }
  await checkLegacy("s0");
  assert.deepEqual(calls, { models: 0, tools: 0 });
  assert.equal(deliveries.length, 0);
  const failed = await host.handle.receive(input("new"));
  assert.equal(failed.status, "delivery_failed");
  assert.deepEqual(calls, { models: 2, tools: 1 });
  assert.equal(deliveries.length, 1);
  const offline = await host.admin.backup();
  await host.close();

  host = await start();
  assert.deepEqual(await host.handle.receive(input("new")), { ...failed, duplicate: true });
  assert.equal(deliveries.length, 1);
  const sent = await host.handle.retry("peer0", "new");
  assert.equal(sent.status, "sent");
  assert.equal(sent.deliveryId, failed.deliveryId);
  assert.deepEqual(deliveries, Array(2).fill({ deliveryId: failed.deliveryId, text: "已执行" }));
  const fresh = await host.handle.rebind("peer0", { expectedSessionId: "s0" });
  const outbound = { peer: "peer0", messageId: "old-0", text: "主动发送" };
  const out = await host.handle.send(outbound);
  assert.equal(out.status, "sent");
  assert.equal(out.sessionId, fresh);
  assert.equal((await host.handle.receive(input("old-0"))).sessionId, "s0");
  const rebound = await host.admin.backup();

  // Neither restoring a pre-upgrade snapshot nor rolling back past a failed delivery
  // may undo a confirmed external send. Each backup still selects its original binding.
  for (const [snapshot, id] of [[before, "s0"], [offline, "s0"], [rebound, fresh]] as const) {
    assert.equal((await host.admin.restore({ id: snapshot.id })).ok, true);
    assert.equal(await host.handle.bind("peer0", id), id);
    assert.ok((await stat(indexPath)).size < oldLimit);
    await checkLegacy(id);
    assert.deepEqual(await host.handle.retry("peer0", "new"), { ...sent, duplicate: true });
    assert.deepEqual(await host.handle.send(outbound), { ...out, duplicate: true });
    assert.deepEqual(calls, { models: 2, tools: 1 });
    assert.equal(deliveries.length, 3);
  }
});
