/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import {
  mkdir,
  readFile,
  appendFile,
  writeFile,
  rename,
  readdir,
  open,
  lstat,
  unlink,
} from "node:fs/promises";
import { basename, join, dirname, relative, resolve, sep, parse } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { outgoingMessage } from "./channel-history.ts";
import { ChannelReceipts, type ReceiptSelection } from "./channel-receipts.ts";
import { captureAtomicWriteFailure, storageErrorCode, storageFailureDetails } from "./storage-errors.ts";
import type { Logger } from "./logger.ts";
import { directoryIdentity, renameDirectory } from "./instance-directory.ts";
import { backgroundRows, existingBackground, type BackgroundIdentity, type PreparedSessionBackground } from "./session-background.ts";
import type { SessionBackgroundReceipt } from "./plugin-api.ts";
export const safeId = (id: string) => {
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(id))
    throw Error("会话 ID 无效");
  return id;
};
export type SessionIndex = {
  version?: number;
  sessions: Record<string, any>;
  [key: string]: any;
};
export function parseSessionIndex(raw: string): SessionIndex {
  const value = JSON.parse(raw);
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !value.sessions ||
    typeof value.sessions !== "object" ||
    Array.isArray(value.sessions)
  )
    throw Error("会话索引损坏，请从备份恢复，未覆盖现有索引");
  return value;
}
export function indexSessionMeta(index: SessionIndex, id: string) {
  const value = Object.hasOwn(index.sessions, id) ? index.sessions[id] : null;
  if (
    value !== null &&
    (!value || typeof value !== "object" || Array.isArray(value))
  )
    throw Error("会话索引记录损坏，请从备份恢复");
  return value;
}
// Only the live usage scan excludes files staged by atomic() before the rename.
const atomicTempName = /\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/;
export async function atomic(file: string, data: string) {
  const temp = file + "." + randomUUID() + ".tmp", started = performance.now();
  const retryDelays = [20, 40, 80, 160, 320, 640, 1000];
  let handle: Awaited<ReturnType<typeof open>> | undefined, ownsTemp = false;
  let phase: "write_temp" | "rename" = "write_temp", attempts = 1, retryWait = 0;
  try {
    // Keep ownership separate from writing: a partial write is ours to clean,
    // but an exclusive-open failure must never remove somebody else's file.
    handle = await open(temp, "wx", 0o600);
    ownsTemp = true;
    await handle.writeFile(data, "utf8");
    await handle.close();
    handle = undefined;
    phase = "rename";
    // Windows readers can briefly hold a handle without delete sharing. Keep the
    // old file and the complete temp intact while retrying the atomic replace.
    for (attempts = 1; ; attempts++) {
      try {
        await rename(temp, file);
        return; // Rename consumed our temp; no further filesystem work can fail.
      } catch (error) {
        if (attempts > retryDelays.length || !["EPERM", "EACCES", "EBUSY"].includes(storageErrorCode(error)))
          throw error;
        const wait = retryDelays[attempts - 1];
        retryWait += wait;
        await delay(wait);
      }
    }
  } catch (error) {
    await handle?.close().catch(() => {});
    let cleanupError: unknown;
    if (ownsTemp) {
      try { await unlink(temp); }
      catch (cleanup) { if (storageErrorCode(cleanup) !== "ENOENT") cleanupError = cleanup; }
    }
    captureAtomicWriteFailure(error, {
      file, phase, attempts, retry_wait_ms: retryWait,
      elapsed_ms: Math.max(0, Math.round(performance.now() - started)), cleanupError,
    });
    throw error;
  }
}
async function directory(path: string) {
  const absolute = resolve(path),
    anchor = parse(absolute).root;
  let current = anchor;
  for (const part of relative(anchor, absolute).split(sep).filter(Boolean)) {
    current = join(current, part);
    let info;
    try {
      info = await lstat(current);
    } catch (error: any) {
      if (error.code !== "ENOENT") throw error;
      await mkdir(current);
      info = await lstat(current);
    }
    if (info.isSymbolicLink() || !info.isDirectory())
      throw Error("记忆路径不能经过链接或普通文件");
  }
}
async function exists(file: string) {
  try {
    await lstat(file);
    return true;
  } catch (error: any) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

// The move itself records the recovery intent. No separate journal can get
// ahead of the rename, and nothing is written inside the original memory.
const rollbackPrefix = ".whalelife-memory-rollback-";
const restorePrefix = ".whalelife-memory-restore-";
const restoreKey = (name: string) => createHash("sha256").update(name).digest("hex").slice(0, 24);
function memoryKey(root: string) {
  const name = basename(resolve(root));
  return restoreKey(process.platform === "win32" ? name.toLowerCase() : name);
}
export function memoryRollbackPath(root: string, token: string, current: string, staged: string) {
  const key = memoryKey(root);
  const proof = restoreKey([key, token, current, staged].join("/"));
  return join(dirname(root), rollbackPrefix + key + "-" + token + "-" + proof);
}

async function recoverInterruptedRestore(root: string, logger: Logger) {
  const parent = dirname(root);
  await directory(parent);
  const present = await exists(root);
  if (present) {
    await directory(root);
    if (await exists(join(root, "index.json"))) return;
  }
  // Older rollbacks only contain a UUID. Never guess which custom memory
  // directory they belong to, even if just one is present.
  const prefix = rollbackPrefix + memoryKey(root) + "-";
  const candidates = (await readdir(parent)).filter(name => name.startsWith(prefix) ||
    /^\.whalelife-memory-rollback-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(name));
  if (!candidates.length) return;
  const stop = "检测到未完成的记忆恢复，已停止初始化以免创建空白记忆。请保留并核对回滚目录和恢复前备份：" + join(parent, candidates[0]);
  // A container or another writer may already have recreated the root.
  if (present || candidates.length !== 1 || !candidates[0].startsWith(prefix)) throw Error(stop);
  const match = /^([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})-[a-f0-9]{24}$/.exec(candidates[0].slice(prefix.length));
  if (!match) throw Error(stop);
  const rollback = join(parent, candidates[0]), stage = join(parent, restorePrefix + match[1]);
  try {
    const current = await directoryIdentity(rollback);
    const staged = await directoryIdentity(stage);
    if (memoryRollbackPath(root, match[1], current, staged) !== rollback) throw Error("恢复目录已变化");
    for (const name of ["index.json", "facts.md"]) {
      const info = await lstat(join(rollback, name));
      if (!info.isFile() || info.nlink !== 1) throw Error("原记忆不完整");
    }
    parseSessionIndex(await readFile(join(rollback, "index.json"), "utf8"));
    await renameDirectory(rollback, root, current);
  } catch (error: any) {
    throw Error(stop + "（" + error.message + "）", { cause: error });
  }
  logger.warn("上次记忆恢复中断，已还原原记忆并保留未安装的副本", { stage });
}
async function checkedTreeEntry(path: string) {
  const info = await lstat(path);
  if (info.isSymbolicLink() || (!info.isDirectory() && (!info.isFile() || info.nlink !== 1)))
    throw Error("记忆中不允许链接或特殊文件");
  return info;
}
async function regularTree(folder: string): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    const info = await checkedTreeEntry(path);
    if (info.isDirectory()) result.push(...(await regularTree(path)));
    else result.push(path);
  }
  return result;
}
type DeliveryLines = { receipt?: number; message?: number };
type EpisodeIndex = {
  size: number; ino: number; dev: number; mtimeMs: number; ctimeMs: number; terminated: boolean;
  lines: number; marks: number[]; deliveries: Map<string, DeliveryLines>;
};
const markInterval = 256;

// Byte offsets refer to physical lines, including blanks. Decode only complete UTF-8 records.
async function* episodeLines(file: string, start: number, end: number) {
  const handle = await open(file, "r");
  let position = start;
  let parts: Buffer[] = [];
  try {
    while (position < end) {
      const buffer = Buffer.allocUnsafe(Math.min(65536, end - position));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (!bytesRead) throw Error("读取期间记忆文件发生变化");
      let from = 0;
      for (let newline = buffer.subarray(0, bytesRead).indexOf(10); newline >= 0;
           newline = buffer.subarray(0, bytesRead).indexOf(10, from)) {
        const piece = buffer.subarray(from, newline);
        const line = parts.length ? Buffer.concat([...parts, piece]) : piece;
        parts = [];
        from = newline + 1;
        yield { line, next: position + from, terminated: true };
      }
      if (from < bytesRead) parts.push(buffer.subarray(from, bytesRead));
      position += bytesRead;
    }
    if (parts.length) yield { line: Buffer.concat(parts), next: end, terminated: false };
  } finally { await handle.close(); }
}

export class Memory {
  root: string;
  logger: Logger;
  queue: Promise<any> = Promise.resolve();
  onChange?: (name: string, payload: any) => void;
  notify(name: string, payload: any) {
    try { this.onChange?.(name, payload); }
    catch (error) { this.logger.warn("记忆通知失败", { error }); }
  }
  constructor(root: string, logger: Logger) {
    this.root = root;
    this.logger = logger;
  }
  sessionDir(id: string) {
    return join(this.root, "sessions", safeId(id));
  }
  async episodePaths(id: string) {
    const directory = join(this.sessionDir(id), "episodes");
    if (await exists(directory)) {
      const parent = await lstat(this.sessionDir(id));
      if (parent.isSymbolicLink() || !parent.isDirectory())
        throw Error("记忆目录不能为链接");
      const info = await lstat(directory);
      if (info.isSymbolicLink() || !info.isDirectory())
        throw Error("记忆目录不能为链接");
      return (await readdir(directory))
        .filter(
          (name) =>
            /^\d{4}-\d{2}\.jsonl$/.test(name) || name === "legacy.jsonl",
        )
        .sort((a, b) =>
          a === "legacy.jsonl"
            ? -1
            : b === "legacy.jsonl"
              ? 1
              : a.localeCompare(b),
        )
        .map((name) => join(directory, name));
    }
    const legacy = join(this.root, "sessions", safeId(id) + ".jsonl");
    return (await exists(legacy)) ? [legacy] : [];
  }
  async summaryPath(id: string) {
    safeId(id);
    const index = await this.sessionIndex(),
      owner = index.summaryOwners?.[id];
    if (typeof owner === "string")
      return join(this.sessionDir(owner), "summaries", id + ".md");
    return join(this.root, "summaries", id + ".md");
  }
  async init() {
    await recoverInterruptedRestore(resolve(this.root), this.logger);
    if (!(await exists(join(this.root, "index.json")))) await this.guardMissingIndex();
    for (const dir of ["sessions", "summaries", "personas"])
      await directory(join(this.root, dir));
    try {
      await writeFile(join(this.root, "facts.md"), "# facts\n", { flag: "wx" });
    } catch (e: any) {
      if (e.code !== "EEXIST") throw e;
    }
    try {
      await writeFile(
        join(this.root, "index.json"),
        JSON.stringify({ version: 1, sessions: {} }, null, 2),
        { flag: "wx" },
      );
    } catch (error: any) {
      if (error.code !== "EEXIST") throw error;
    }
    await this.migrate();
    this.logger.info("记忆就绪", { root: this.root });
  }
  // Startup/restore only, before requests can write. Every legacy source survives in a verified backup.
  async migrate() {
    const index = await this.sessionIndex();
    const legacy = (await readdir(join(this.root, "sessions"))).filter(
      (name) =>
        /^[a-zA-Z0-9_-]{1,100}\.jsonl$/.test(name) &&
        !indexSessionMeta(index, name.slice(0, -6))?.deleted,
    );
    if (legacy.length) {
      const files = await regularTree(this.root);
      const backup = join(
        dirname(resolve(this.root)),
        "backups",
        "memory-migration",
        randomUUID(),
      );
      if (resolve(backup).startsWith(resolve(this.root) + sep))
        throw Error("迁移备份不能放在记忆目录内");
      await directory(join(backup, "data"));
      const manifest: any[] = [];
      for (const file of files) {
        const path = relative(this.root, file),
          value = await readFile(file);
        const target = join(backup, "data", path);
        await directory(dirname(target));
        await writeFile(target, value, { flag: "wx" });
        const sha256 = createHash("sha256").update(value).digest("hex");
        if (
          createHash("sha256")
            .update(await readFile(target))
            .digest("hex") !== sha256
        )
          throw Error("迁移备份校验失败");
        manifest.push({
          path: path.split(sep).join("/"),
          bytes: value.length,
          sha256,
        });
      }
      await writeFile(
        join(backup, "manifest.json"),
        JSON.stringify(
          {
            version: 1,
            kind: "before-memory-v2",
            created_at: new Date().toISOString(),
            files: manifest,
          },
          null,
          2,
        ),
      );
      for (const name of legacy) {
        const id = name.slice(0, -6),
          source = join(this.root, "sessions", name);
        if (indexSessionMeta(index, id)?.deleted) continue;
        const folder = this.sessionDir(id),
          target = join(folder, "episodes", "legacy.jsonl");
        await directory(dirname(target));
        const raw = await readFile(source, "utf8");
        const rows: any[] = [];
        const lines = raw.split("\n");
        for (let n = 0; n < lines.length; n++) {
          if (!lines[n].trim()) continue;
          try {
            const row = JSON.parse(lines[n]);
            if (!row || typeof row !== "object" || Array.isArray(row))
              throw Error("无效记录");
            row.id ??=
              "legacy_" +
              createHash("sha256")
                .update(id + ":" + n + ":" + lines[n])
                .digest("hex")
                .slice(0, 32);
            rows.push(row);
          } catch {
            if (n !== lines.length - 1)
              throw Error("迁移中止：JSONL 中间行损坏，原件和备份均保留");
            this.logger.warn("迁移时忽略最后半行，原件保存在备份", { id });
          }
        }
        const content =
          rows.map((row) => JSON.stringify(row)).join("\n") +
          (rows.length ? "\n" : "");
        if (await exists(target)) {
          if ((await readFile(target, "utf8")) !== content)
            throw Error("迁移目标与旧档案不一致，未覆盖");
        } else await atomic(target, content);
        index.summaryOwners ??= {};
        const migratedSummaries = new Set<string>();
        for (const summary of [
          id,
          ...rows
            .map((row) => row.summary_id)
            .filter(
              (value) =>
                typeof value === "string" &&
                /^[a-zA-Z0-9_-]{1,100}$/.test(value),
            ),
          ...rows.flatMap((row) =>
            typeof row.persona_revision === "string"
              ? ["", ":session"].map(
                  (scope) =>
                    "p_" +
                    createHash("sha256")
                      .update(id + ":" + row.persona_revision + scope)
                      .digest("hex")
                      .slice(0, 40),
                )
              : [],
          ),
        ]) {
          const old = join(this.root, "summaries", summary + ".md");
          if (!(await exists(old))) continue;
          const dest = join(folder, "summaries", summary + ".md");
          await directory(dirname(dest));
          if (!(await exists(dest)))
            await atomic(dest, await readFile(old, "utf8"));
          index.summaryOwners = { ...index.summaryOwners, [summary]: id };
          migratedSummaries.add(old);
        }
        const meta = {
          ...indexSessionMeta(index, id),
          file: `sessions/${id}/episodes/legacy.jsonl`,
          format: 2,
        };
        index.sessions = { ...index.sessions, [id]: meta };
        await atomic(
          join(folder, "session.json"),
          JSON.stringify(meta, null, 2),
        );
        index.version = 2;
        await atomic(
          join(this.root, "index.json"),
          JSON.stringify(index, null, 2),
        );
        // Owner mapping is durable before removing legacy copies; interrupted migration can resume.
        for (const old of migratedSummaries) await unlink(old);
        await unlink(source);
      }
      this.logger.info("旧记忆迁移完成", { sessions: legacy.length, backup });
    }
    index.version = 2;
    await new ChannelReceipts(this.root, index, true).commit(atomic, this.logger);
  }
  serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn);
    this.queue = next.catch((error) => {
      const storage = storageFailureDetails(error);
      if (storage) {
        try { this.logger.warn("文件原子写入失败", { storage }); }
        catch { /* A diagnostic failure must not stop later queued writes. */ }
      }
    });
    return next;
  }
  private async guardMissingIndex() {
    if (await exists(join(this.root, "channel-receipts")))
      throw Error("发现渠道回执目录但缺少 index.json，已停止创建空索引以防重复投递，请核对完整记忆备份");
  }
  private async sessionIndex(): Promise<SessionIndex> {
    try {
      return parseSessionIndex(
        await readFile(join(this.root, "index.json"), "utf8"),
      );
    } catch (error: any) {
      if (error.code === "ENOENT") {
        await this.guardMissingIndex();
        return { version: 1, sessions: {} };
      }
      throw error;
    }
  }
  // Atomic index replacement makes this a snapshot read, so callers holding serial can use it too.
  async sessionMeta(id: string) {
    return indexSessionMeta(await this.sessionIndex(), safeId(id));
  }
  // Includes deletion tombstones so channel bindings cannot silently resurrect them.
  async listSessionMeta() {
    return this.serial(async () => {
      const index = await this.sessionIndex();
      return Object.fromEntries(
        Object.keys(index.sessions).map((id) => [id, indexSessionMeta(index, id)]),
      );
    });
  }
  /** One authoritative selection, committed in the same queue as deletion and restore. */
  currentSession(input: { id?: string; create?: boolean; legacyId?: string } = {}, guard: (id?: string) => void = () => {}) {
    return this.serial(async () => {
      guard();
      const index = await this.sessionIndex();
      const live = (id: string) => !!indexSessionMeta(index, safeId(id)) && !indexSessionMeta(index, id)?.deleted;
      if (input.create !== undefined && typeof input.create !== "boolean") throw Error("新建会话参数无效");
      if (input.id !== undefined && input.create) throw Error("不能同时选择和新建会话");
      let id = input.id;
      if (id !== undefined && !live(id)) throw Error("请选择存在且未删除的会话");
      if (id === undefined && !input.create) {
        if (index.current_session !== undefined && live(index.current_session)) id = index.current_session;
        // A stale browser is never allowed to replace an established server selection.
        else if (index.current_session === undefined && typeof input.legacyId === "string" &&
          /^[a-zA-Z0-9_-]{1,100}$/.test(input.legacyId) && live(input.legacyId)) id = input.legacyId;
        else id = Object.entries(index.sessions).filter(([key]) => live(key)).reverse()
          .sort((a, b) => String(b[1].updatedAt ?? "").localeCompare(String(a[1].updatedAt ?? "")))[0]?.[0];
      }
      const created = id === undefined;
      id ??= "web_" + randomUUID().replaceAll("-", "");
      guard(id);
      if (id === index.current_session) return id;
      if (created) {
        index.sessions[id] = { createdAt: new Date().toISOString() };
        await directory(this.sessionDir(id));
      }
      guard(id);
      index.current_session = id;
      await atomic(join(this.root, "index.json"), JSON.stringify(index, null, 2));
      if (created) {
        try { await atomic(join(this.sessionDir(id), "session.json"), JSON.stringify(index.sessions[id], null, 2)); }
        catch (error) { this.logger.warn("当前会话已保存，元数据副本更新失败", { id, error }); }
      }
      return id;
    });
  }
  /** Channel route/receipt commits share the authoritative index transaction. */
  channelRoute<T>(
    key: string,
    update: (route: any, sessions: Record<string, any>) => Promise<{ route?: any; result: T }>,
    selection?: ReceiptSelection,
  ): Promise<T> {
    if (!/^[a-f0-9]{64}$/.test(key)) throw Error("渠道绑定键无效");
    return this.serial(async () => {
      const index = await this.sessionIndex();
      if (index.channel_routes !== undefined && (!index.channel_routes || typeof index.channel_routes !== "object" || Array.isArray(index.channel_routes)))
        throw Error("渠道回执索引损坏，请检查记忆备份");
      const receipts = new ChannelReceipts(this.root, index);
      const changed = await update(await receipts.route(key, selection), index.sessions);
      if (changed.route === undefined) return changed.result;
      const route = changed.route, id = safeId(route.sessionId);
      const binding = { channel: route.channel, account: route.account, peer: route.peer, owner: route.owner };
      const mirrors = new Set<string>();
      for (const other of Object.keys(index.sessions)) {
        const meta = indexSessionMeta(index, other);
        if (other === id || !meta?.channel_bindings?.[key]) continue;
        const bindings = { ...meta.channel_bindings };
        delete bindings[key];
        index.sessions[other] = { ...meta, channel_bindings: bindings };
        if (!meta.deleted) mirrors.add(other);
      }
      const previous = indexSessionMeta(index, id);
      if (JSON.stringify(previous?.channel_bindings?.[key]) !== JSON.stringify(binding)) {
        if (previous?.deleted) throw Error("渠道绑定的会话已删除");
        index.sessions[id] = { ...previous, channel_bindings: { ...previous?.channel_bindings, [key]: binding } };
        mirrors.add(id);
      }
      for (const sessionId of mirrors) await directory(this.sessionDir(sessionId));
      await receipts.update(key, route);
      await receipts.commit(atomic, this.logger);
      for (const sessionId of mirrors) {
        try {
          await atomic(join(this.sessionDir(sessionId), "session.json"), JSON.stringify(index.sessions[sessionId], null, 2));
        } catch (error) {
          // session.json is a projection. Never report an already committed CAS as failed.
          this.logger.warn("渠道绑定已保存，会话元数据副本更新失败", { sessionId, error });
        }
      }
      return changed.result;
    });
  }
  saveSessionMeta(id: string, patch: Record<string, unknown>, guard?: () => void) {
    safeId(id);
    return this.serial(async () => {
      guard?.();
      if (!patch || typeof patch !== "object" || Array.isArray(patch))
        throw Error("会话元数据无效");
      const index = await this.sessionIndex(),
        previous = indexSessionMeta(index, id);
      guard?.();
      if (previous?.deleted) throw Error("会话已删除，请新建会话");
      const meta = { ...previous, ...patch };
      index.sessions = { ...index.sessions, [id]: meta };
      await atomic(
        join(this.root, "index.json"),
        JSON.stringify(index, null, 2),
      );
      await directory(this.sessionDir(id));
      await atomic(
        join(this.sessionDir(id), "session.json"),
        JSON.stringify(meta, null, 2),
      );
      return meta;
    });
  }
  async readFacts() {
    return (await readFile(join(this.root, "facts.md"), "utf8"))
      .split(/\r?\n/)
      .filter((x) => x.trim() && !x.startsWith("#"));
  }
  writeFacts(lines: string[]) {
    return this.serial(() =>
      atomic(
        join(this.root, "facts.md"),
        "# facts\n" + lines.join("\n") + "\n",
      ),
    );
  }
  addFact(text: string) {
    return this.serial(async () => {
      text = text.replace(/[\r\n]+/g, " ").trim();
      if (!text || text.startsWith("#") || text.length > 2000)
        throw Error("事实不能为空或超过 2000 字");
      await appendFile(join(this.root, "facts.md"), text + "\n");
      this.logger.info("记忆事实追加", { file: "facts.md", count: 1 });
      return "已记下：" + text;
    });
  }
  async readSession(id: string, limit = Infinity) {
    const result: any[] = [];
    for (const file of await this.episodePaths(id)) {
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1)
        throw Error("记忆文件不能为链接");
      const lines = (await readFile(file, "utf8")).split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].trim()) continue;
        try {
          result.push(JSON.parse(lines[i]));
        } catch {
          if (i !== lines.length - 1) throw Error("JSONL 中间行损坏：" + file);
          this.logger.warn("忽略 JSONL 最后半行", { file });
        }
      }
    }
    return result.slice(-limit);
  }
  private episodeIndexes = new Map<string, EpisodeIndex>();
  private async indexEpisode(file: string) {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw Error("记忆文件不能为链接");
    const previous = this.episodeIndexes.get(file);
    const sameFile = previous?.ino === info.ino && previous.dev === info.dev;
    if (sameFile && previous.size === info.size && previous.mtimeMs === info.mtimeMs &&
        previous.ctimeMs === info.ctimeMs) return previous;
    const append = sameFile && previous.terminated && previous.size < info.size;
    const index: EpisodeIndex = {
      size: info.size, ino: info.ino, dev: info.dev, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs,
      terminated: true, lines: append ? previous.lines : 0,
      marks: append ? previous.marks.slice() : [0],
      deliveries: new Map(append ? previous.deliveries : []),
    };
    for await (const { line, next, terminated } of episodeLines(file, append ? previous.size : 0, info.size)) {
      // A receipt type or its generated sent_ ID must occur literally, or as a JSON Unicode escape.
      // Ordinary rows only need a newline count for the sparse index.
      if (line.includes('"channel_receipt"') || line.includes('"sent_') || line.includes('\\u')) {
        let row;
        try { row = JSON.parse(line.toString("utf8")); } catch { /* validated when this line is requested */ }
        const projected = outgoingMessage(row?.session, row);
        const key = projected?.id ?? (row?.type === "message" && typeof row.id === "string" &&
          row.id.startsWith("sent_") ? row.id : undefined);
        if (key) {
          const refs = index.deliveries.get(key);
          index.deliveries.set(key, projected
            ? { ...refs, receipt: refs?.receipt ?? index.lines }
            : { ...refs, message: index.lines });
        }
      }
      index.lines += 1;
      index.terminated = terminated;
      if (index.lines % markInterval === 0) index.marks.push(next);
    }
    this.episodeIndexes.set(file, index);
    return index;
  }
  private async indexedEpisodes(id: string) {
    const files = [];
    let total = 0;
    for (const file of await this.episodePaths(id)) {
      const index = await this.indexEpisode(file);
      files.push({ file, index, base: total });
      total += index.lines;
    }
    return { files, total };
  }
  private async *readEpisodeRows(file: string, index: EpisodeIndex, from: number, end: number) {
    const mark = Math.floor(from / markInterval);
    let at = mark * markInterval;
    for await (const { line, terminated } of episodeLines(file, index.marks[mark], index.size)) {
      if (at >= from) {
        const text = line.toString("utf8");
        if (text.trim()) {
          let row;
          try { row = JSON.parse(text); }
          catch {
            if (terminated) throw Error("JSONL 中间行损坏：" + file);
            this.logger.warn("忽略 JSONL 最后半行", { file });
          }
          if (row !== undefined) yield { at, row };
        }
      }
      if (++at >= end) break;
    }
  }
  /** Project at the first sent receipt, using the last materialized message when present. */
  async readConversationPage(id: string, limit: number, before?: number) {
    const { files, total } = await this.indexedEpisodes(id);
    const until = Math.min(before ?? total, total);
    const newest: { at: number; row: any }[] = [];
    for (let i = files.length - 1; i >= 0 && newest.length <= limit; i--) {
      const { file, index, base } = files[i];
      let end = Math.min(index.lines, until - base);
      while (end > 0 && newest.length <= limit) {
        const start = Math.max(0, end - Math.max(limit + 1, 120));
        const entries = [];
        for await (const entry of this.readEpisodeRows(file, index, start, end)) entries.push(entry);
        for (const { at, row } of entries.reverse()) {
          const projected = outgoingMessage(row.session, row);
          if (!projected && row.type !== "message") continue;
          const key = projected?.id ?? row.id;
          let message = row;
          if (typeof key === "string" && key.startsWith("sent_")) {
            const first = files.find(part => part.index.deliveries.get(key)?.receipt !== undefined);
            if (first) {
              if (!projected || first !== files[i] || first.index.deliveries.get(key)!.receipt !== at) continue;
              message = projected;
              const last = files.findLast(part => part.index.deliveries.get(key)?.message !== undefined);
              if (last) {
                const line = last.index.deliveries.get(key)!.message!;
                for await (const entry of this.readEpisodeRows(last.file, last.index, line, line + 1)) message = entry.row;
              }
            }
          }
          newest.push({ at: base + at, row: message });
          if (newest.length > limit) break;
        }
        end = start;
      }
    }
    const hasMore = newest.length > limit;
    if (hasMore) newest.pop();
    newest.reverse();
    return {
      items: newest.map(entry => entry.row), positions: newest.map(entry => entry.at), total,
      start: newest[0]?.at ?? 0, end: newest.length ? newest[newest.length - 1].at + 1 : 0, hasMore,
    };
  }
  appendContext(input: PreparedSessionBackground, identity: BackgroundIdentity, beforeWrite: () => void): Promise<SessionBackgroundReceipt> {
    return this.serial(async () => {
      beforeWrite();
      const id = safeId(input.sessionId), index = await this.sessionIndex(), previous = indexSessionMeta(index, id);
      if (!previous || previous.deleted) throw Error("背景会话不存在或已删除");
      await directory(this.sessionDir(id));
      const saved = existingBackground(input, await this.readSession(id));
      beforeWrite();
      if (saved) return saved;
      const ts = new Date().toISOString(), rows = backgroundRows(input, identity, ts);
      const file = join(this.sessionDir(id), "episodes", ts.slice(0, 7) + ".jsonl");
      await directory(dirname(file));
      let raw = "";
      try {
        const info = await lstat(file);
        if (!info.isFile() || info.isSymbolicLink()) throw Error("背景记录文件不能是链接或目录");
        raw = await readFile(file, "utf8");
      } catch (error: any) { if (error.code !== "ENOENT") throw error; }
      // Never repair or truncate unrelated history as part of this new API.
      for (const line of raw.split("\n")) if (line.trim()) JSON.parse(line);
      beforeWrite();
      await atomic(file, raw + (raw && !raw.endsWith("\n") ? "\n" : "") + rows.map(row => JSON.stringify(row) + "\n").join(""));
      // The episode replacement is the commit. Index and mirror failures cannot
      // turn this success into a false failure or cause a caller to write twice.
      const warn = () => {
        try { this.logger.warn("会话背景已保存，元数据或通知更新失败", { session: id, group_id: input.id }); } catch {}
      };
      index.sessions = { ...index.sessions, [id]: { ...previous, file: relative(this.root, file).split(sep).join("/"), format: 2, updatedAt: ts } };
      try { await atomic(join(this.root, "index.json"), JSON.stringify(index, null, 2)); }
      catch { warn(); }
      try { await atomic(join(this.sessionDir(id), "session.json"), JSON.stringify(index.sessions[id], null, 2)); }
      catch { warn(); }
      for (const row of rows) { try { this.notify("memory/recorded", row); } catch { warn(); } }
      return { id: input.id, recordIds: [...input.recordIds], duplicate: false };
    });
  }
  appendEvent(line: any, options: { once?: boolean } = {}) {
    return this.serial(async () => {
      // Check under the same write queue: a previous append may have committed
      // before a later metadata write failed. Never repeat that message/event.
      if (options.once) {
        if (typeof line.id !== "string" || !line.id) throw Error("幂等记录需要固定ID");
        const previous = (await this.readSession(line.session)).find(row => row.id === line.id);
        if (previous) {
          if (previous.type !== line.type || previous.text !== line.text || previous.delivery_id !== line.delivery_id)
            throw Error("相同记忆ID的内容不一致");
          return;
        }
      }
      const file = join(
        this.sessionDir(line.session),
        "episodes",
        new Date().toISOString().slice(0, 7) + ".jsonl",
      );
      const index = await this.sessionIndex(),
        previous = indexSessionMeta(index, line.session);
      if (previous?.deleted) throw Error("会话已删除，请新建会话");
      await directory(dirname(file));
      let raw = "";
      try {
        raw = await readFile(file, "utf8");
      } catch (e: any) {
        if (e.code !== "ENOENT") throw e;
      }
      if (raw && !raw.endsWith("\n")) {
        const tailStart = raw.lastIndexOf("\n") + 1;
        let complete = true;
        try {
          JSON.parse(raw.slice(tailStart));
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          complete = false;
        }
        // A failed separator write must leave the complete record intact.
        if (complete) await appendFile(file, "\n");
        else {
          await atomic(file, raw.slice(0, tailStart));
          this.logger.warn("修复 JSONL 尾部", { file });
        }
      }
      const saved = { ts: new Date().toISOString(), ...line, id: line.id || randomUUID() };
      await appendFile(file, JSON.stringify(saved) + "\n");
      index.sessions = {
        ...index.sessions,
        [line.session]: {
          ...previous,
          file: relative(this.root, file).split(sep).join("/"),
          format: 2,
          updatedAt: new Date().toISOString(),
        },
      };
      await atomic(
        join(this.root, "index.json"),
        JSON.stringify(index, null, 2),
      );
      await atomic(
        join(this.sessionDir(line.session), "session.json"),
        JSON.stringify(index.sessions[line.session], null, 2),
      );
      this.logger.info("记忆写入", { file, count: 1 });
      this.notify("memory/recorded", saved);
      if (saved.type === "message") this.notify(saved.role === "user" ? "channel/message" : "channel/reply", saved);
    });
  }
  writeSummary(id: string, md: string, sessionId?: string) {
    return this.serial(async () => {
      safeId(id);
      const index = await this.sessionIndex();
      const owner =
        sessionId ||
        index.summaryOwners?.[id] ||
        (indexSessionMeta(index, id) ? id : null);
      if (
        sessionId &&
        typeof index.summaryOwners?.[id] === "string" &&
        index.summaryOwners[id] !== sessionId
      )
        throw Error("摘要已属于其他会话，不能更改归属");
      let file = join(this.root, "summaries", id + ".md");
      if (owner) {
        if (indexSessionMeta(index, safeId(owner))?.deleted)
          throw Error("会话已删除");
        file = join(this.sessionDir(owner), "summaries", id + ".md");
        index.summaryOwners = { ...index.summaryOwners, [id]: owner };
        await atomic(
          join(this.root, "index.json"),
          JSON.stringify(index, null, 2),
        );
      }
      await directory(dirname(file));
      await atomic(file, md);
    });
  }
  async readSummary(id: string) {
    try {
      return await readFile(await this.summaryPath(id), "utf8");
    } catch (e: any) {
      if (e.code === "ENOENT") return "";
      throw e;
    }
  }
  async status() {
    const root = join(this.root, "sessions");
    const sessions = new Set<string>();
    let bytes = 0;
    async function scan(folder: string, session?: string): Promise<void> {
      for (const name of await readdir(folder)) {
        const path = join(folder, name);
        const id = session ?? name.replace(/\.jsonl$/, "");
        try {
          const info = await checkedTreeEntry(path);
          if (info.isDirectory()) await scan(path, id);
          else if (!atomicTempName.test(name)) {
            sessions.add(id);
            bytes += info.size;
          }
        } catch (error) {
          // Only live statistics tolerate a listed child vanishing during a
          // rename or deletion. The sessions root and migration stay strict.
          if (storageErrorCode(error) !== "ENOENT") throw error;
        }
      }
    }
    await checkedTreeEntry(root);
    await scan(root);
    return { files: sessions.size, bytes, updatedAt: new Date().toISOString() };
  }
}
