/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { SessionIndex } from "./memory.ts";
import type { Logger } from "./logger.ts";

// The first byte of the existing message key distributes large and small routes
// across at most 256 files in total, independently of session rebinding.
const INLINE_BYTES = 512 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const object = (v: any) => !!v && typeof v === "object" && !Array.isArray(v);
type Bucket = Record<string, Record<string, any>>;
type Parts = (string | null)[];
export type ReceiptSelection = "binding" | { messageKey: string; leader?: boolean };
const shardName = (n: number, sha: string) => n.toString(16).padStart(2, "0") + "-" + sha + ".json";
const checksum = (parts: Parts, keys: string[]) => hash(JSON.stringify([parts, keys.sort()]));

function check(valid: unknown): asserts valid {
  if (!valid) throw Error("渠道回执索引或分片损坏，请保留记忆目录并核对完整备份");
}
function slot(key: string) {
  check(HASH.test(key));
  return parseInt(key.slice(0, 2), 16);
}

/** One transaction under Memory.serial (or offline migration/restore).
 * Shards are immutable. index.json is the only commit point for both bindings
 * and receipts. Nothing is cached across a restore or a failed transaction. */
export class ChannelReceipts {
  private root: string;
  private index: SessionIndex;
  private folder: string;
  private old?: Parts;
  private inline: string[] = [];
  private loaded = new Map<number, Bucket>();
  private dirty = new Set<number>();

  constructor(root: string, index: SessionIndex, migrating = false) {
    this.root = root;
    this.folder = join(root, "channel-receipts");
    this.index = index;
    const store = index.channel_receipts;
    if (store === undefined) return;
    check(store?.version === 1 && Array.isArray(store.parts) && store.parts.length === 256 &&
      store.parts.every((v: any) => v === null || (typeof v === "string" && HASH.test(v))) &&
      object(index.channel_routes));
    const external = [];
    for (const [key, route] of Object.entries<any>(index.channel_routes)) {
      check(HASH.test(key) && object(route));
      if (route.receipts === undefined) external.push(key);
      else {
        // An older host can still add an entirely new peer after a downgrade.
        // Never allow it to replace any existing sharded route with an empty ledger.
        check(migrating && object(route.receipts));
        this.inline.push(key);
      }
    }
    check(checksum(store.parts, external) === store.checksum);
    this.old = store.parts;
  }
  verifyBackup(files: { path: string; sha256: string }[]) {
    if (!this.old) return;
    const hashes = new Map(files.map(f => [f.path, f.sha256]));
    for (const [n, sha] of this.old.entries())
      if (sha) check(hashes.get("channel-receipts/" + shardName(n, sha)) === sha);
  }
  private async directory(create = false) {
    if (create) {
      try { await mkdir(this.folder, { mode: 0o700 }); }
      catch (error: any) { if (error.code !== "EEXIST") throw error; }
    }
    const info = await lstat(this.folder);
    check(info.isDirectory() && !info.isSymbolicLink());
  }
  private filename(n: number, sha: string) {
    return join(this.folder, shardName(n, sha));
  }
  private async readPart(n: number, sha: string): Promise<Buffer> {
    try {
      await this.directory();
      const file = this.filename(n, sha), before = await lstat(file);
      check(before.isFile() && before.nlink === 1 && before.size <= 64 * 1024 * 1024);
      const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const info = await handle.stat();
        check(info.isFile() && info.nlink === 1 && info.dev === before.dev && info.ino === before.ino && info.size === before.size);
        const data = await handle.readFile();
        check(hash(data) === sha);
        return data;
      } finally { await handle.close(); }
    } catch (error: any) {
      if (error.code === "ENOENT") throw Error("渠道回执分片缺失，已停止处理该消息，请核对完整记忆备份", { cause: error });
      throw error;
    }
  }
  private async bucket(n: number): Promise<Bucket> {
    const cached = this.loaded.get(n);
    if (cached) return cached;
    const sha = this.old?.[n];
    const bucket: Bucket = sha ? JSON.parse((await this.readPart(n, sha)).toString("utf8")) : {};
    check(object(bucket));
    for (const [key, records] of Object.entries(bucket)) {
      check(HASH.test(key) && this.index.channel_routes[key] && object(records));
      for (const [msg, value] of Object.entries(records))
        check(slot(msg) === n && object(value) && object(value.receipt));
    }
    this.loaded.set(n, bucket);
    return bucket;
  }
  /** Only for restore and callers explicitly editing a full route. */
  async expand() {
    if (!this.index.channel_receipts) return;
    const routes = this.index.channel_routes;
    for (const route of Object.values<any>(routes)) route.receipts = {};
    for (const [n, sha] of this.old!.entries()) {
      if (!sha) continue;
      for (const [key, receipts] of Object.entries(await this.bucket(n)))
        Object.assign(routes[key].receipts, receipts);
    }
    this.loaded.clear();
    delete this.index.channel_receipts;
  }
  async route(key: string, selection?: ReceiptSelection) {
    if (!selection) await this.expand();
    const route = this.index.channel_routes?.[key];
    if (!route || !this.index.channel_receipts || !selection) return route;
    const receipts: Record<string, any> = {};
    const load = async (msg: string) => {
      const saved = (await this.bucket(slot(msg)))[key]?.[msg];
      if (saved) receipts[msg] = saved;
      return saved;
    };
    if (selection !== "binding") {
      const saved = await load(selection.messageKey);
      const leader = saved?.receipt.group_message_id;
      if (selection.leader && leader) await load(hash(JSON.stringify([leader, "in"])));
    }
    return { ...route, receipts };
  }
  async update(key: string, route: any) {
    this.index.channel_routes ??= {};
    if (!this.index.channel_receipts) {
      this.index.channel_routes[key] = route;
      return;
    }
    // A binding-only update has no receipts; all older shards remain reachable.
    const { receipts, ...binding } = route;
    this.index.channel_routes[key] = binding;
    for (const [msg, value] of Object.entries(receipts)) {
      const n = slot(msg), bucket = await this.bucket(n);
      (bucket[key] ??= {})[msg] = value;
      this.dirty.add(n);
    }
  }
  private split() {
    check(object(this.index.channel_routes));
    for (const [key, route] of Object.entries<any>(this.index.channel_routes)) {
      check(HASH.test(key) && object(route) && object(route.receipts));
      for (const [msg, value] of Object.entries<any>(route.receipts)) {
        check(object(value) && object(value.receipt));
        const n = slot(msg);
        let bucket = this.loaded.get(n);
        if (!bucket) this.loaded.set(n, bucket = {});
        (bucket[key] ??= {})[msg] = value;
        this.dirty.add(n);
      }
      // Older hosts must reject this layout, never see an empty replay ledger.
      delete route.receipts;
    }
  }
  async commit(atomic: (file: string, data: string) => Promise<void>, logger: Logger) {
    const index = this.index, file = join(this.root, "index.json");
    for (const key of this.inline) await this.update(key, index.channel_routes[key]);
    const parts: Parts = index.channel_receipts ? [...this.old!] : Array(256).fill(null);
    const split = !index.channel_receipts && (this.old !== undefined ||
      (index.channel_routes && Buffer.byteLength(JSON.stringify(index.channel_routes)) > INLINE_BYTES));
    if (split) this.split();
    const staged: string[] = [];
    const discard = async (path: string) => {
      try { await this.directory(); await unlink(path); }
      catch (error: any) {
        if (error.code !== "ENOENT") {
          try { logger.warn("未引用的渠道回执分片清理失败", { code: error.code }); } catch { /* already committed */ }
        }
      }
    };
    try {
      if (this.dirty.size) await this.directory(true);
      for (const n of this.dirty) {
        const raw = JSON.stringify(this.loaded.get(n)), sha = hash(raw);
        if (this.old?.[n] !== sha) {
          const path = this.filename(n, sha);
          await atomic(path, raw);
          staged.push(path);
          await this.readPart(n, sha);
        }
        parts[n] = sha;
      }
      if (this.old || split)
        index.channel_receipts = { version: 1, parts, checksum: checksum(parts, Object.keys(index.channel_routes)) };
      await atomic(file, JSON.stringify(index, null, 2));
    } catch (error) {
      for (const path of staged) await discard(path);
      throw error;
    }
    // A crash before cleanup can leave an unreferenced file, never a missing
    // live shard. Do not scan or delete files outside this transaction.
    for (const [n, sha] of (this.old ?? []).entries())
      if (sha && parts[n] !== sha) await discard(this.filename(n, sha));
  }
}
