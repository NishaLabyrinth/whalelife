/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { atomic } from "./memory.ts";
import { directoryAt, isPackageDataPath, verifyRuntimePath } from "./official-package-files.ts";
import { validPluginId } from "./plugin-state.ts";
import { parseHostRange } from "./package-host-range.ts";
import { mutableJsonPaths, runtimePaths } from "./package-mutable-json.ts";

export type CommunityInstallReceipt = { id: string; name: string; version: string; sha256: string; dependencies: string[];
  hostRange?: string; dependencyVersions?: Record<string, string>; transactionId?: string;
  repository?: string; bundledPluginIds?: string[]; mutableJson?: string[]; runtimePaths?: string[] };
export type OfficialInstallReceipt = CommunityInstallReceipt & { repository: string; platform: string; arch: string;
  bundledPluginIds: string[]; preserve: string[] };
export type RetainedRuntime = { id: string; repository: string; community: boolean; platform: string; arch: string; runtimePaths: string[] };
type PackageInstalls = { community: Map<string, CommunityInstallReceipt>; official: Map<string, OfficialInstallReceipt>;
  retained?: Map<string, RetainedRuntime> };
const filename = "community-installs.json";
const maxReceiptBytes = 4 * 1024 * 1024;

// A removed package leaves only the origin and paths of its data. No install or delivery metadata survives here.
function retainedRuntime(item: RetainedRuntime): RetainedRuntime {
  if (!validPluginId(item?.id) || typeof item.repository !== "string" ||
      !/^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/?$/i.test(item.repository) || /\/\.{1,2}\/?$/.test(item.repository) ||
      typeof item.community !== "boolean" || ![item.platform, item.arch].every(value =>
        typeof value === "string" && /^[a-z0-9]{1,16}$/.test(value) && value !== "any"))
    throw Error("插件保留的运行资料来源无效。");
  const paths = runtimePaths(item.runtimePaths);
  if (!paths.length) throw Error("插件保留的运行资料路径为空。");
  return {id:item.id, repository:item.repository, community:item.community, platform:item.platform, arch:item.arch, runtimePaths:paths};
}

export async function readPackageInstalls(root: string) {
  const receipts: PackageInstalls = {community:new Map(), official:new Map()};
  const config = await directoryAt(root, "config");
  if (!config) return receipts;
  const file = join(config, filename);
  const stat = await lstat(file).catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; });
  if (!stat) return receipts;
  if (!stat.isFile() || stat.size > maxReceiptBytes) throw Error("社区插件安装记录不是有效的本地文件。");
  const record = JSON.parse(await readFile(file, "utf8"));
  if (record?.format !== 1 || !Array.isArray(record.installs) ||
      (record.retainedRuntime !== undefined && !Array.isArray(record.retainedRuntime)) ||
      (record.officialInstalls !== undefined && !Array.isArray(record.officialInstalls))) throw Error("插件安装记录格式无效。");
  for (const item of [...record.installs, ...(record.officialInstalls ?? [])]) {
    if (!validPluginId(item?.id) || typeof item.name !== "string" || typeof item.version !== "string" ||
        typeof item.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(item.sha256) ||
        (item.hostRange !== undefined && !parseHostRange(item.hostRange)) ||
        (item.transactionId !== undefined && (typeof item.transactionId !== "string" ||
          !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(item.transactionId))) ||
        !Array.isArray(item.dependencies) || !item.dependencies.every(validPluginId) ||
        (item.dependencyVersions !== undefined && (!item.dependencyVersions || typeof item.dependencyVersions !== "object" ||
          Array.isArray(item.dependencyVersions) || Object.keys(item.dependencyVersions).length !== item.dependencies.length ||
          !item.dependencies.every((id: string) => typeof item.dependencyVersions[id] === "string" && /^\d+\.\d+\.\d+$/.test(item.dependencyVersions[id])))))
      throw Error("社区插件安装记录不完整。");
    runtimePaths(item.runtimePaths, mutableJsonPaths(item.mutableJson));
  }
  for (const item of record.installs) {
    if (receipts.community.has(item.id)) throw Error("社区插件安装记录重复。");
    if ((item.repository !== undefined && (typeof item.repository !== "string" || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/i.test(item.repository))) ||
        (item.bundledPluginIds !== undefined && (!Array.isArray(item.bundledPluginIds) ||
          !item.bundledPluginIds.every((id: unknown) => validPluginId(id) && id.startsWith(item.id + "/")))))
      throw Error("社区插件安装记录的来源或随包子插件无效。");
    receipts.community.set(item.id,item);
  }
  for (const item of record.officialInstalls ?? []) {
    if (receipts.official.has(item.id) || typeof item.repository !== "string" || !/^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/.test(item.repository) ||
        typeof item.platform !== "string" || typeof item.arch !== "string" || !Array.isArray(item.preserve) ||
        !item.preserve.every((p: unknown) => typeof p === "string") || !Array.isArray(item.bundledPluginIds) ||
        !item.bundledPluginIds.every((id: unknown) => validPluginId(id) && id.startsWith(item.id + "/"))) throw Error("官方插件安装记录无效。");
    receipts.official.set(item.id,item);
  }
  for (const item of record.retainedRuntime ?? []) {
    const kept = retainedRuntime(item);
    if (receipts.community.has(kept.id) || receipts.official.has(kept.id) || receipts.retained?.has(kept.id))
      throw Error("插件保留的运行资料记录重复或与安装记录冲突。");
    (receipts.retained ??= new Map()).set(kept.id, kept);
  }
  return receipts;
}

/** Called inside the host's package transaction, after every newly installed plugin is active. */
export async function recordPackageInstalls(root: string, installs: CommunityInstallReceipt[], official: OfficialInstallReceipt[] = []) {
  if (!installs.length && !official.length) return;
  const current = await readPackageInstalls(root);
  for (const item of [...installs, ...official]) {
    runtimePaths(item.runtimePaths, mutableJsonPaths(item.mutableJson));
    current.retained?.delete(item.id);
  }
  for (const item of installs) current.community.set(item.id, item);
  for (const item of official) current.official.set(item.id, item);
  await savePackageInstalls(root, current);
}

/** Old uninstallers sometimes left a receipt and data directories after removing every program file. */
export async function receiptHasProgram(root: string, receipt: CommunityInstallReceipt) {
  const base = await directoryAt(root,"plugins/" + receipt.id.split("/").join("/sub/"));
  if (!base) return false;
  const preserve = (receipt as Partial<OfficialInstallReceipt>).preserve;
  const runtime = runtimePaths(receipt.runtimePaths, receipt.mutableJson);
  async function occupied(parent: string): Promise<boolean> {
    const directory = await directoryAt(base!,parent);
    if (!directory) return false;
    for (const item of await readdir(directory,{withFileTypes:true})) {
      const path = parent ? parent + "/" + item.name : item.name;
      if (item.isSymbolicLink()) return true;
      if (runtime.includes(path)) {
        try { await verifyRuntimePath(join(directory, item.name)); }
        catch { return true; }
        continue;
      }
      if (isPackageDataPath(path,preserve)) continue;
      if (!item.isDirectory() || await occupied(path)) return true;
    }
    return false;
  }
  return occupied("");
}

/** Commit while the removed program files are still in the file transaction's rollback area. */
export async function removePackageInstall(root: string, id: string, expected: CommunityInstallReceipt | undefined, community: boolean,
  removedIds: ReadonlySet<string>, staleChildren: ReadonlyMap<string,CommunityInstallReceipt>, retained?: RetainedRuntime) {
  const current = await readPackageInstalls(root);
  const selected = community ? current.community : current.official;
  const receipt = selected.get(id);
  if (!isDeepStrictEqual(receipt,expected) || (community ? current.official : current.community).has(id))
    throw Error("插件的安装记录已变化，请重新确认卸载。");
  let pruned = false;
  for (const records of [current.official,current.community]) for (const child of records.values()) {
    if (!child.id.startsWith(id + "/")) continue;
    if (!isDeepStrictEqual(child,staleChildren.get(child.id)) || await receiptHasProgram(root,child))
      throw Error("子插件的安装记录已变化，请重新确认卸载。");
    records.delete(child.id);
    pruned = true;
  }
  for (const other of [...current.community.values(), ...current.official.values()]) {
    if (other.id === id || !other.dependencies.some(dep => removedIds.has(dep))) continue;
    if (await receiptHasProgram(root,other)) throw Error("请先卸载依赖它的插件：" + other.name + "。");
  }
  if (!receipt && !pruned && !retained) return;
  if (retained) {
    const kept = retainedRuntime(retained);
    if (kept.id !== id || kept.community !== community ||
        (receipt?.repository && receipt.repository.replace(/\/$/, "").toLowerCase() !== kept.repository.replace(/\/$/, "").toLowerCase()))
      throw Error("插件保留的运行资料与卸载来源不符。");
    (current.retained ??= new Map()).set(id, kept);
  }
  selected.delete(id);
  await savePackageInstalls(root, current);
}

/** Older internal callers remove community receipts by their pinned release hash. */
export async function removeCommunityInstall(root: string, id: string, expectedSha256: string | undefined) {
  const expected = (await readPackageInstalls(root)).community.get(id);
  if (expected?.sha256 !== expectedSha256) throw Error("社区插件的安装记录已变化，请重新确认卸载。");
  return removePackageInstall(root,id,expected,true,new Set([id]),new Map());
}

async function savePackageInstalls(root: string, current: PackageInstalls) {
  const content = JSON.stringify({ format: 1, installs: [...current.community.values()], officialInstalls: [...current.official.values()],
    ...(current.retained?.size && {retainedRuntime:[...current.retained.values()]}) }, null, 2);
  if (Buffer.byteLength(content) > maxReceiptBytes) throw Error("社区插件安装记录超过大小限制。");
  const config = (await directoryAt(root, "config", true))!;
  await atomic(join(config, filename), content);
}

export { recordPackageInstalls as recordCommunityInstalls };

export async function readCommunityInstalls(root: string) {
  return (await readPackageInstalls(root)).community;
}
