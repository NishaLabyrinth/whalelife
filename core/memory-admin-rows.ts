/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { constants, type Stats } from "node:fs";
import { lstat, open, type FileHandle } from "node:fs/promises";

export class MemoryAdminError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "MemoryAdminError";
    this.status = status;
  }
}

export async function regularFile(path: string) {
  const info = await lstat(path);
  if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1)
    throw new MemoryAdminError("记忆与备份中不允许符号链接、硬链接或特殊文件");
  return info;
}

const changed = () => new MemoryAdminError("会话文件在读取期间发生变化，请刷新后重试", 409);
const sameFile = (a: Stats, b: Stats) =>
  b.isFile() && b.nlink === 1 && a.dev === b.dev && a.ino === b.ino &&
  a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;

export async function withArchiveFile<T>(
  path: string, run: (file: FileHandle, info: Stats) => Promise<T>,
): Promise<T> {
  const info = await regularFile(path);
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!sameFile(info, await file.stat())) throw changed();
    const result = await run(file, info);
    if (!sameFile(info, await file.stat()) || !sameFile(info, await regularFile(path)))
      throw changed();
    return result;
  } finally {
    await file.close();
  }
}

// Keep the old safety budget for a single record or requested page, never for a month or session.
const maxBytes = 64 * 1024 * 1024;

/** Split before decoding so a multibyte character can span chunks. Offsets count bytes. */
export async function* archiveLines(file: FileHandle, size: number, start = 0) {
  let parts: Buffer[] = [], pending = 0;
  while (start < size) {
    const chunk = Buffer.allocUnsafe(Math.min(128 * 1024, size - start));
    const { bytesRead } = await file.read(chunk, 0, chunk.length, start);
    if (!bytesRead) throw changed();
    const data = chunk.subarray(0, bytesRead);
    let from = 0;
    while (from < bytesRead) {
      const end = data.indexOf(10, from);
      const part = data.subarray(from, end < 0 ? bytesRead : end);
      pending += part.length;
      if (pending > maxBytes)
        throw new MemoryAdminError("单条会话记录超过 64 MiB，请在本机检查原始档案", 413);
      if (end < 0) {
        parts.push(part);
        break;
      }
      const line = parts.length ? Buffer.concat([...parts, part], pending) : part;
      parts = [];
      pending = 0;
      from = end + 1;
      yield { line, next: start + from, terminated: true };
    }
    start += bytesRead;
  }
  if (pending) yield { line: Buffer.concat(parts, pending), next: size, terminated: false };
}

type LastPersona = { id: string | null; name: string } | null;
type FileIndex = { info: Stats; count: number; marks: number[]; last: LastPersona };
export type ArchiveCache = Map<string, FileIndex>;
const stride = 128;

/** One request, in legacy/month order. Only matching rows on this page retain their contents. */
export class ArchiveRows {
  items: any[] = [];
  warnings: string[] = [];
  total = 0;
  bytes = 0;
  mtime = 0;
  last: LastPersona = null;
  private pageBytes = 0;
  private offset: number;
  private end: number;
  private query: string;
  constructor(offset: number, limit: number, query: string) {
    this.offset = offset;
    this.end = offset + limit;
    this.query = query;
  }

  async read(path: string, cache: ArchiveCache) {
    const result = await withArchiveFile(path, async (file, info) => {
      this.bytes += info.size;
      this.mtime = Math.max(this.mtime, info.mtimeMs);
      if (this.warnings.length > 100) return;
      const previous = cache.get(path);
      const cached = !this.query && previous && sameFile(previous.info, info) ? previous : undefined;
      const base = this.total;
      if (cached && (base >= this.end || base + cached.count <= this.offset)) {
        this.total += cached.count;
        return cached;
      }
      // Unfiltered pages seek by valid row number. A search must still count every match.
      const mark = cached
        ? Math.min(cached.marks.length - 1, Math.floor(Math.max(0, this.offset - base) / stride))
        : 0;
      this.total += mark * stride;
      const index: FileIndex = { info, count: 0, marks: [0], last: null };
      let number = 0;
      for await (const { line, next, terminated } of archiveLines(file, info.size, cached?.marks[mark])) {
        number++;
        const text = line.toString("utf8");
        if (!text.trim()) continue;
        let row;
        try {
          row = JSON.parse(text);
          if (!row || typeof row !== "object" || Array.isArray(row)) throw Error();
        } catch {
          if (cached) throw changed();
          this.warnings.push(terminated ? `第 ${number} 行记录损坏，已跳过` : "已忽略最后一行未完成的记录");
          if (this.warnings.length > 100) {
            this.warnings.push("损坏记录过多，已停止读取");
            break;
          }
          continue;
        }
        if (!cached) {
          if (++index.count % stride === 0 && index.marks.length < 4096) index.marks.push(next);
          if (row.type === "message" &&
              (typeof row.persona_id === "string" || typeof row.persona_name === "string")) {
            index.last = {
              id: typeof row.persona_id === "string" ? row.persona_id : null,
              name: typeof row.persona_name === "string" ? row.persona_name : row.persona_id,
            };
          }
        }
        if (this.query && !JSON.stringify(row).toLocaleLowerCase().includes(this.query)) continue;
        const at = this.total++;
        if (at >= this.offset && at < this.end) {
          this.pageBytes += line.length;
          if (this.pageBytes > maxBytes)
            throw new MemoryAdminError("本页会话记录超过 64 MiB，请减少每页条数或缩小搜索范围", 413);
          this.items.push(row);
        }
        if (cached && this.total >= this.end) break;
      }
      if (cached) this.total = base + cached.count;
      return cached ?? index;
    });
    if (!result) return;
    this.last = result.last ?? this.last;
    // Cache only clean files and small metadata, never decoded messages or search results.
    if (!this.warnings.length && (result.last?.id?.length ?? 0) + (result.last?.name.length ?? 0) <= 1024) {
      cache.delete(path);
      if (cache.size >= 128) cache.delete(cache.keys().next().value!);
      cache.set(path, result);
    }
  }
}
