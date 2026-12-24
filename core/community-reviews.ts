/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { readFileSync } from "node:fs";
import { validPluginId } from "./plugin-state.ts";
import { parseHostRange } from "./package-host-range.ts";
import { mutableJsonPaths, runtimePaths } from "./package-mutable-json.ts";
import { marketMetadata } from "./market-download.ts";
import { networkFetch, type NetworkFetch } from "./network-proxy.ts";
import type { ReviewedCommunityEntry, ReviewedCommunityRelease } from "./community-packages.ts";

const official = JSON.parse(readFileSync(new URL("../market/official-releases.json", import.meta.url), "utf8"));
const reservedIds = new Set<string>();
for (const entry of official.plugins) {
  reservedIds.add(entry.id);
  reservedIds.add(entry.parentId ? entry.parentId + "/" + entry.id : entry.id);
  for (const release of entry.verifiedReleases) for (const id of release.bundledPluginIds ?? []) reservedIds.add(id);
}
export const isReservedPluginId = (id: string) => reservedIds.has(id);
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const platforms = new Set(["any", "aix", "darwin", "freebsd", "linux", "openbsd", "sunos", "win32", "android", "netbsd"]);
const arches = new Set(["any", "arm", "arm64", "ia32", "loong64", "mips", "mipsel", "ppc", "ppc64", "riscv64", "s390", "s390x", "x64"]);
const githubRepo = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)\/?$/;
function validRepository(value: unknown): value is string {
  const match = typeof value === "string" && githubRepo.exec(value);
  return !!match && ![".", ".."].includes(match[2]);
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function version(value: unknown): value is string {
  return typeof value === "string" && versionPattern.test(value);
}
function pluginId(value: unknown): value is string {
  return validPluginId(value) && value.length <= 200;
}
function idList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 128 && value.every(pluginId) && new Set(value).size === value.length;
}
class InvalidReview extends Error {
  readonly pluginId: string;
  constructor(pluginId: string, detail: string) {
    super("社区发行包审核记录无效（" + pluginId + "）：" + detail);
    this.pluginId = pluginId;
  }
}
function invalid(context: string, detail: string): never {
  throw new InvalidReview(context, detail);
}

function reviewedRelease(value: unknown, id: string, repository: string, required: string[]): ReviewedCommunityRelease {
  if (!record(value) || !version(value.version) || typeof value.hostRange !== "string" || !parseHostRange(value.hostRange) ||
      typeof value.platform !== "string" || !platforms.has(value.platform) ||
      typeof value.arch !== "string" || !arches.has(value.arch))
    return invalid(id, "缺少经过验证的插件版本、宿主版本或运行平台");
  const prefix = repository.replace(/\/$/, "") + "/releases/download/v" + value.version + "/";
  if (typeof value.assetUrl !== "string" || !value.assetUrl.startsWith(prefix) ||
      !/^[A-Za-z0-9_-][A-Za-z0-9._+-]{0,180}\.wlpkg\.gz$/.test(value.assetUrl.slice(prefix.length)) ||
      typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.sha256) ||
      typeof value.sizeBytes !== "number" || !Number.isSafeInteger(value.sizeBytes) || value.sizeBytes < 1 || value.sizeBytes > 2 * 1024 ** 3)
    return invalid(id, "附件须固定到原仓库对应正式版本，并填写确切大小和 SHA-256");
  const deps = value.dependencies;
  if (!record(deps) || Object.keys(deps).length !== required.length ||
      !required.every(key => Object.hasOwn(deps, key) && version(deps[key])))
    return invalid(id, "每项必需插件都要登记已验证的版本");
  const parentCompatibility = value.parentCompatibility;
  if (parentCompatibility !== undefined && (parentCompatibility !== "minimum" || !id.includes("/")))
    return invalid(id, "parentCompatibility 只允许社区子插件为其直接父插件登记 minimum");
  const children = value.bundledPluginIds ?? [];
  if (!idList(children) || children.some(child => !child.startsWith(id + "/")))
    return invalid(id, "包内子插件必须使用归属本插件的完整 ID");
  let mutableJson: string[];
  try { mutableJson = mutableJsonPaths(value.mutableJson); }
  catch { return invalid(id, "mutableJson 必须逐一登记可合并的 JSON 配置相对路径"); }
  let runtime: string[];
  try { runtime = runtimePaths(value.runtimePaths, mutableJson); }
  catch { return invalid(id, "runtimePaths 必须逐一登记独立的运行资料相对路径，不能与配置路径冲突"); }
  return { version: value.version, hostRange: value.hostRange, platform: value.platform, arch: value.arch,
    assetUrl: value.assetUrl, sha256: value.sha256, sizeBytes: value.sizeBytes,
    dependencies: Object.fromEntries(required.map(key => [key, deps[key] as string])), bundledPluginIds: children,
    ...(value.mutableJson !== undefined ? { mutableJson } : {}),
    ...(value.runtimePaths !== undefined ? { runtimePaths:runtime } : {}),
    ...(parentCompatibility === "minimum" ? { parentCompatibility } : {}) };
}

function reviewedEntry(entry: Record<string, unknown>, id: string, primaryIds: ReadonlySet<string>, includeManual: boolean) {
  if (Object.hasOwn(entry, "parentCompatibility")) return invalid(id, "parentCompatibility 须登记在已审核发行包中");
  if (Object.hasOwn(entry, "mutableJson")) return invalid(id, "mutableJson 须登记在已审核发行包中");
  if (Object.hasOwn(entry, "runtimePaths")) return invalid(id, "runtimePaths 须登记在已审核发行包中");
  if (entry.verifiedReleases === undefined && !includeManual) return;
  const listedReleases = entry.verifiedReleases === undefined ? [] : entry.verifiedReleases;
  if (!validRepository(entry.repository) ||
      typeof entry.name !== "string" || !entry.name.trim() || typeof entry.installation !== "string" ||
      typeof entry.description !== "string" || !idList(entry.dependencies) || entry.dependencies.includes(id) ||
      !Array.isArray(listedReleases) || listedReleases.length > 256)
    return invalid(id, "仓库、依赖或发行版本列表不完整");
  if (id.includes("/") && !entry.dependencies.includes(id.slice(0, id.lastIndexOf("/"))))
    return invalid(id, "子插件需要登记直接父插件依赖");
  const releases: ReviewedCommunityRelease[] = [];
  for (const value of listedReleases) {
    const release = reviewedRelease(value, id, entry.repository, entry.dependencies);
    const minimumHost = parseHostRange(release.hostRange)!.minimum;
    const overlaps = (a: string, b: string) => a === b || a === "any" || b === "any";
    if (releases.some(prev => prev.version === release.version && parseHostRange(prev.hostRange)!.minimum === minimumHost &&
      overlaps(prev.platform, release.platform) && overlaps(prev.arch, release.arch))) return invalid(id, "同版本的平台匹配重复");
    for (const child of release.bundledPluginIds ?? [])
      if (primaryIds.has(child)) return invalid(id, "包内子插件 ID 已被占用：" + child);
    releases.push(release);
  }
  if (releases.length || includeManual) return { id, repository: entry.repository, name: entry.name, description: entry.description,
    ...(version(entry.version) ? {version:entry.version} : {}),
    installation: entry.installation, dependencies: entry.dependencies, verifiedReleases: releases };
}

/** Validation tools fail closed on any error. Runtime readers can report and omit individual plugins. */
export function reviewedCommunityEntries(catalog: unknown,
    onInvalid: (error: InvalidReview) => void = error => { throw error; }, includeManual = false): ReviewedCommunityEntry[] {
  if (!record(catalog) || !Array.isArray(catalog.community) || !Array.isArray(catalog.official))
    return invalid("catalog", "目录结构不完整");
  const primaryIds = new Set(reservedIds);
  for (const entry of catalog.official) {
    if (!record(entry) || !pluginId(entry.id)) return invalid("official", "无效的官方条目");
    primaryIds.add(entry.id);
  }
  const duplicates = new Set<string>();
  for (const entry of catalog.community) {
    if (!record(entry) || !pluginId(entry.id)) continue;
    if (primaryIds.has(entry.id)) duplicates.add(entry.id);
    primaryIds.add(entry.id);
  }
  const reviewed = [];
  const owners = new Map<string, string>();
  const conflicts = new Map<string, string>();
  for (const entry of catalog.community) {
    try {
      if (!record(entry) || !pluginId(entry.id)) invalid("catalog", "插件 ID 无效或重名");
      if (duplicates.has(entry.id)) invalid(entry.id, "插件 ID 无效或重名");
      const plugin = reviewedEntry(entry, entry.id, primaryIds, includeManual);
      if (!plugin) continue;
      for (const child of plugin.verifiedReleases.flatMap(release => release.bundledPluginIds ?? [])) {
        const owner = owners.get(child);
        if (owner && owner !== plugin.id) {
          conflicts.set(owner, child);
          conflicts.set(plugin.id, child);
        } else owners.set(child, plugin.id);
      }
      reviewed.push(plugin);
    } catch (err) {
      if (!(err instanceof InvalidReview)) throw err;
      onInvalid(err);
    }
  }
  return reviewed.filter(plugin => {
    const child = conflicts.get(plugin.id);
    if (!child) return true;
    onInvalid(new InvalidReview(plugin.id, "包内子插件 ID 已被占用：" + child));
    return false;
  });
}

export async function readPublishedCommunityReviews(shutdown: AbortSignal, request: NetworkFetch = networkFetch,
    onInvalid: (error: InvalidReview) => void = error => console.warn(error.message), includeManual = false) {
  const catalog = await marketMetadata("catalog.json", shutdown, request);
  return reviewedCommunityEntries(JSON.parse(catalog.toString("utf8")), onInvalid, includeManual);
}
