/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile, readdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { ChannelReceipts } from "../core/channel-receipts.ts";
import { atomic, Memory } from "../core/memory.ts";
import { MemoryAdmin } from "../core/memory-admin.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const digest = (...fields: string[]) => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
const key = digest("demo", "one", "peer"), messageKey = digest("0", "in");
const logger: any = { info() {}, warn() {}, error() {} };
async function fixture() {
  const root = await temporaryDirectory("whale-receipt-storage-");
  const memory = new Memory(join(root, "memory"), logger);
  const path = join(memory.root, "index.json"), folder = join(memory.root, "channel-receipts");
  await memory.init();
  const binding = { channel: "demo", account: "one", peer: "peer", owner: "demo" };
  await memory.saveSessionMeta("s", { channel_bindings: { [key]: binding } });
  const read = async () => JSON.parse(await readFile(path, "utf8"));
  const old = await read(), receipts: Record<string, any> = {};
  for (let i = 0; i < 40; i++) {
    const id = String(i);
    receipts[digest(id, "in")] = {
      sessionId: "s", receipt: {
        type: "channel_receipt", channel_key: key, external_message_id: id, direction: "in",
        fingerprint: digest("sender", id), delivery_id: "delivery_" + digest(key, id, "in"),
        status: "sent", text: ("sample-" + id).padEnd(15000, "z"),
      },
    };
  }
  old.channel_routes = { [key]: { ...binding, sessionId: "s", receipts } };
  await writeFile(path, JSON.stringify(old));
  const admin = new MemoryAdmin(memory, { root, locks: new Set() }, logger);
  const lookup = () => memory.channelRoute(key, async route => ({ result: route.receipts[messageKey] }), { messageKey });
  return { memory, path, folder, read, old, receipts, admin, lookup };
}

test("interrupted split or update leaves the previously committed ledger usable", async () => {
  const { memory, path, folder, old, read, receipts, lookup } = await fixture();
  const before = await readFile(path);
  let written = 0;
  await assert.rejects(new ChannelReceipts(memory.root, await read()).commit(async (file, raw) => {
    if (++written === 3) throw Error("interrupted split");
    await atomic(file, raw);
  }, logger), /interrupted split/);
  assert.deepEqual(await readFile(path), before);
  assert.deepEqual(await readdir(folder), []);
  await memory.init();
  const snapshot = await read(), files = await readdir(folder);
  assert.ok(files.length > 1 && files.length <= 256);
  assert.equal(snapshot.channel_routes[key].receipts, undefined);
  assert.ok((await stat(path)).size < 32768);
  const whole = await read();
  await new ChannelReceipts(memory.root, whole).expand();
  assert.deepEqual(whole, old);
  const transaction = new ChannelReceipts(memory.root, await read());
  const route = await transaction.route(key, { messageKey });
  route.receipts[messageKey].receipt.text = "replacement";
  await transaction.update(key, route);
  await assert.rejects(transaction.commit(async (file, raw) => {
    if (file === path) throw Error("index busy");
    await atomic(file, raw);
  }, logger), /index busy/);
  assert.deepEqual(await read(), snapshot);
  assert.deepEqual(await readdir(folder), files);
  assert.deepEqual(await lookup(), receipts[messageKey]);

  // A normal update replaces only its own bucket. Reopening never needs the superseded file.
  await memory.channelRoute(key, async state => {
    state.receipts[messageKey].receipt.text = "replacement";
    return { route: state, result: undefined };
  }, { messageKey });
  const updated = await readdir(folder);
  assert.equal(updated.length, files.length);
  assert.equal(updated.filter(name => !files.includes(name)).length, 1);
  await memory.init();
  assert.equal((await lookup()).receipt.text, "replacement");
});

test("missing or altered shards never look like an unseen message or a complete backup", async () => {
  const { memory, path, folder, read, admin, lookup } = await fixture();
  await memory.init();
  const part = (await readdir(folder)).find(name => name.startsWith(messageKey.slice(0, 2) + "-"))!;
  const file = join(folder, part);
  const saved = await readFile(file), index = await readFile(path);
  await rename(file, file + ".held");
  await assert.rejects(lookup, /分片缺失/);
  await assert.rejects(admin.backup(), /分片损坏/);
  await rename(file + ".held", file);
  await writeFile(file, "{}");
  await assert.rejects(lookup, /分片损坏/);
  await assert.rejects(admin.backup(), /分片损坏/);
  assert.equal((await admin.backups()).items.length, 0);
  assert.deepEqual(await readFile(path), index);
  await writeFile(file, saved);
  const altered = await read();
  altered.channel_receipts.parts[parseInt(messageKey.slice(0, 2), 16)] = null;
  await writeFile(path, JSON.stringify(altered));
  await assert.rejects(lookup, /分片损坏/);
  await writeFile(path, index);
  await rename(path, path + ".held");
  await assert.rejects(memory.init(), /缺少 index/);
  await assert.rejects(memory.saveSessionMeta("s", {}), /缺少 index/);
  await assert.rejects(lookup, /缺少 index/);
  await assert.rejects(stat(path), { code: "ENOENT" });
  await rename(path + ".held", path);
  assert.equal((await lookup()).receipt.status, "sent");
});

test("startup imports a new inline peer from an older host without shadowing sharded routes", async () => {
  const { memory, path, read, receipts, lookup } = await fixture();
  await memory.init();
  const index = await read();
  const peer = "new", extra = digest("demo", "one", peer);
  const binding = { channel: "demo", account: "one", peer, owner: "demo" };
  const record = structuredClone(receipts[messageKey]);
  record.receipt.channel_key = extra;
  record.receipt.delivery_id = "delivery_" + digest(extra, "0", "in");
  index.sessions.s.channel_bindings[extra] = binding;
  index.channel_routes[extra] = { ...binding, sessionId: "s", receipts: { [messageKey]: record } };
  await writeFile(path, JSON.stringify(index));
  await memory.init();
  assert.deepEqual(await lookup(), receipts[messageKey]);
  assert.deepEqual(await memory.channelRoute(extra, async r => ({ result: r.receipts[messageKey] }), { messageKey }), record);
  const other = await read();
  other.channel_routes[key].receipts = {};
  await writeFile(path, JSON.stringify(other));
  await assert.rejects(memory.init(), /分片损坏/);
});
