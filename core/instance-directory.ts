/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { lstat, mkdir, readdir, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export async function directoryIdentity(path: string) {
  const info = await lstat(path, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink() || !info.ino) throw Error("无法确认更新目录身份：" + path);
  // Same representation as the existing plugin replacement journal.
  return [info.dev, info.ino, info.birthtimeNs].join("/");
}

// Only for a completed snapshot or a directory swap, never a replacement of an
// existing destination. Another operation can take either name while waiting.
export async function renameDirectory(from: string, to: string, expected: string) {
  const parent = dirname(to);
  const targetParent = await directoryIdentity(parent);
  const waits = [20, 40, 80, 160];
  for (let attempt = 0; ; attempt++) {
    if (attempt && await directoryIdentity(parent) !== targetParent)
      throw Error("目标父目录已被替换，已停止操作：" + parent);
    if (await directoryIdentity(from) !== expected) throw Error("待移动目录已被替换，已停止操作：" + from);
    const occupied = await lstat(to).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (occupied) throw Object.assign(Error("目标目录已存在，未覆盖：" + to), { code: "EEXIST" });
    try {
      await rename(from, to);
      return;
    } catch (error: any) {
      if (!["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      if (attempt === waits.length) {
        error.message += "（目录改名已尝试 5 次，请检查文件占用或目录权限）";
        throw error;
      }
      await delay(waits[attempt]);
    }
  }
}

// Check every ancestor before crossing it. readdir also detects case aliases on case-insensitive volumes.
export async function directoryAt(root: string, relative: string, create = false, made?: Set<string>) {
  let parent = root;
  const rootInfo = await lstat(parent);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw Error("宿主目录不是普通目录");
  for (const part of relative.split("/").filter(Boolean)) {
    const names = await readdir(parent), aliases = names.filter(name => name.toLowerCase() === part.toLowerCase());
    if (aliases.some(name => name !== part)) throw Error(`目录名大小写冲突：${part}`);
    parent = join(parent, part);
    if (!aliases.length && !create) return undefined;
    if (!aliases.length) {
      try { await mkdir(parent); made?.add(parent); } catch (error: any) { if (error.code !== "EEXIST") throw error; }
    }
    const stat = await lstat(parent);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error(`目录使用了链接或不是目录：${part}`);
  }
  return parent;
}
