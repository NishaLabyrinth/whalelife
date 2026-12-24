/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { checkPackageUpdate, directoryAt, existingRuntimePaths, inspectOfficialFiles, installOfficialFiles, matchesReleaseManifest, replaceOfficialFiles, uninstallOfficialFiles } from "./official-package-files.ts";
import { mutableJsonPaths, runtimePaths } from "./package-mutable-json.ts";
import { applyPluginRemoval, inspectPluginRemoval, pluginRemovalBackups } from "./plugin-removal-files.ts";
import { ensureCachedPackage, ensureOfficialPackage } from "./official-package-download.ts";
import { compareVersions as compare, compatibleHostFloor, stableVersion } from "./package-host-range.ts";
import type { Runtime } from "./runtime.ts";
import { readPackageInstalls, receiptHasProgram, recordPackageInstalls, removePackageInstall, type CommunityInstallReceipt, type OfficialInstallReceipt, type RetainedRuntime } from "./community-install-receipts.ts";

export type PackageRelease = {
  version: string; hostRange: string; platform: string; arch: string; sha256: string;
  assetUrl?: string; sizeBytes?: number; inventorySha256?: string;
  composition?: Pick<Parameters<typeof import("./official-package-composition.ts").ensureComposedOfficialPackage>[1], "packagePart" | "zipPart"> & { name: string; version: string };
  dependencies: Record<string, string>; bundledPluginIds?: string[]; recognitionOnly?: boolean;
  parentCompatibility?: "minimum";
  conditionalBundledPluginIds?: string[];
  mutableJson?: string[];
  runtimePaths?: string[];
};
type Release = PackageRelease;
export type PackageEntry = { id: string; name: string; repository: string; parentId: string | null; requiredPlugins: string[]; preserve?: string[]; verifiedReleases: Release[];
  community?: boolean; readInventory?: (sha256: string) => Promise<Buffer> };
type Entry = PackageEntry;
type ReviewedChild = { id: string; repository: string; verifiedReleases?: readonly PackageRelease[] };
type InstalledBuild = { runtimeId: string; version: string; platform: string; arch: string; sha256: string; sourceCommit: string };
type Card = { id: string; description: string; installation: string };
type CommunityPolicy = {
  available(root: string, id: string, paths?: readonly string[], deep?: boolean): Promise<void>;
  verify(root: string, entry: Entry, release: Release): Promise<void>;
  managedIds?: ReadonlySet<string>;
};
type Step = { action: "install" | "enable" | "reuse" | "uninstall" | "update"; id: string; name: string; version: string };
type Item = { entry: Entry; pathId: string; eligible: Release[]; target?: Release; existing?: Release; installedVersion?: string; installed: boolean; reason: string; enabled: boolean; active: boolean; inventoryUnavailable?: boolean;
  verifiedInstalledHash?: string; bundledPluginIds?: string[]; independentPluginIds?: string[]; receiptBundledPluginIds?: string[];
  mutableDigest?: string; modifiedJson?: string[]; installedArchive?: string;
  removalRuntime?: string[]; removalConflict?: string; childData?: string[];
  removal?: Awaited<ReturnType<typeof inspectPluginRemoval>>; extraPluginIds?: string[] };
const read = (file: string) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
const registry: { plugins: Entry[]; installedBuilds?: InstalledBuild[] } = read("../market/official-releases.json");
const catalog = read("../market/catalog.json");
const cards: Card[] = catalog.official;
const shippedChildren: readonly ReviewedChild[] = catalog.community ?? [];
const hostVersion: string = read("../package.json").version;
type Requirement = { version: string; minimum: boolean };
const satisfies = (version: string, required: Requirement) => version === required.version ||
  (required.minimum && stableVersion.test(required.version) && compare(version, required.version) > 0);

const parentOf = (pathId: string) => pathId.split("/").slice(0, -1).join("/");

function dependencyOrder(root: Item, items: Map<string, Item>, updating: boolean) {
  const ordered = new Map<Item, Map<string, Item>>(), visiting = new Set<Item>();
  const byPath = new Map([...items.values()].map(item => [item.pathId, item]));
  function visit(part: Item) {
    if (ordered.has(part)) return;
    if (visiting.has(part)) throw Error("发行清单包含循环依赖。");
    visiting.add(part);
    // Installed releases can predate changes to the current catalog's required plugins.
    const ids = part.existing && !(updating && part === root)
      ? Object.keys(part.existing.dependencies) : part.entry.requiredPlugins;
    const dependencies = new Map<string, Item>();
    for (const id of ids) {
      const dependency = items.get(id) ?? byPath.get(id);
      if (!dependency) throw Error("发行清单缺少依赖版本：" + id);
      dependencies.set(id, dependency);
      visit(dependency);
    }
    visiting.delete(part);
    ordered.set(part, dependencies);
  }
  visit(root);
  return [...ordered];
}
const programDirectory = (id: string) => "plugins/" + id.split("/").join("/sub/");
const baseSpec = (item: Item) => ({directory:programDirectory(item.pathId),
  preserve:item.childData?.length ? [...(item.entry.preserve ?? []), ...item.childData] : item.entry.preserve});
const installData = (item: Item, release: Release) => [...(release.runtimePaths ?? []), ...(item.childData ?? [])];
const removalSpec = (item: Item) => ({...baseSpec(item), runtimePaths:item.existing?.runtimePaths ?? item.removalRuntime});
const spec = (item: Item, release: Release) => ({...baseSpec(item), sha256:release.sha256, recognitionOnly:release.recognitionOnly,
  ...(release.runtimePaths?.length && {runtimePaths:release.runtimePaths}),
  ...(release.mutableJson && {mutableJson:release.mutableJson})});
function withRuntime(release: Release, prior?: readonly string[]): Release {
  if (!prior?.length) return release;
  const paths = new Set([...runtimePaths(prior), ...runtimePaths(release.runtimePaths)]);
  return {...release, runtimePaths:runtimePaths([...paths], release.mutableJson)};
}
const repositoryKey = (url: string) => url.replace(/\/$/, "").toLowerCase();
function inventorySpec(item: Item, release: Release) {
  const files = spec(item, release);
  return {
    ...files,
    ...(release.inventorySha256 && {sha256:release.inventorySha256, recognitionOnly:true,
      ...(release.mutableJson?.length && !release.recognitionOnly && {archiveSha256:release.sha256})}),
    ...(release === item.existing && release.recognitionOnly && item.installedArchive && {archiveSha256:item.installedArchive}),
    ...(release === item.existing && item.mutableDigest && {mutableDigest:item.mutableDigest}),
  };
}

// A shipped snapshot may backfill older receipts, but never grants an install URL
// or authorizes another build with the same version number.
function shippedReview(entry: Entry, id: string, version: string, sha256: string) {
  const source = entry.community ? shippedChildren.find(e => e.id === id)
    : registry.plugins.find(e => (e.parentId ? e.parentId + "/" + e.id : e.id) === id);
  if (!source || repositoryKey(source.repository) !== repositoryKey(entry.repository)) return;
  return source.verifiedReleases?.find(r => r.sha256 === sha256 && r.version === version &&
    (r.platform === process.platform || r.platform === "any") && (r.arch === process.arch || r.arch === "any"));
}
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const releaseFor = (part: Item, version: string) => part.existing?.version === version ? part.existing : part.eligible.find(r => r.version === version)!;

export class PluginPackages {
  private communityReceipts = new Map<string, CommunityInstallReceipt>();
  private officialReceipts = new Map<string, OfficialInstallReceipt>();
  private retained?: Map<string, RetainedRuntime>;
  private receiptError = "";
  private unscannedDependents: CommunityInstallReceipt[] = [];
  private staleChildren = new Map<string,CommunityInstallReceipt>();
  private runtime: Runtime;
  private entries: Entry[];
  private installedBuilds: InstalledBuild[];
  private cards: Card[];
  private community?: CommunityPolicy;
  private readonly reviewedChildren: readonly ReviewedChild[];
  constructor(runtime: Runtime, entries = registry.plugins, installedBuilds = registry.installedBuilds ?? [],
    catalogCards = cards, community?: CommunityPolicy, reviewedChildren: readonly ReviewedChild[] = []) {
    this.runtime = runtime;
    this.entries = entries;
    this.installedBuilds = installedBuilds;
    this.cards = catalogCards;
    this.community = community;
    this.reviewedChildren = reviewedChildren;
  }

  private async inspect(entry: Entry, updating: boolean, removing: boolean): Promise<Item> {
    const runtime = this.runtime;
    const pathId = entry.parentId ? entry.parentId + "/" + entry.id : entry.id;
    const record = runtime.records.get(pathId);
    const retained = !record && this.retained?.get(pathId);
    const reuse = retained && retained.platform === process.platform && retained.arch === process.arch &&
      retained.community === !!entry.community && repositoryKey(retained.repository) === repositoryKey(entry.repository);
    const releases = entry.verifiedReleases.filter(r => (r.platform === process.platform || (entry.community && r.platform === "any")) &&
      (r.arch === process.arch || (entry.community && r.arch === "any")))
      .sort((a, b) => compare(b.version, a.version) || compare(
        compatibleHostFloor(b.hostRange, hostVersion) ?? "", compatibleHostFloor(a.hostRange, hostVersion) ?? ""));
    const eligible = releases.filter(r => !r.recognitionOnly && compatibleHostFloor(r.hostRange, hostVersion));
    const target = eligible[0];
    const item: Item = { entry, pathId, eligible, target, installedVersion: record?.manifest.version, installed: !!record,
      enabled: runtime.pluginState.enabled(pathId), active: record?.status === "active", reason: "" };
    // A removed independent child may have left data below sub/. Only its own
    // retained receipt can name it. The parent never acquires those paths.
    if (this.retained) for (const child of this.retained.values()) {
      if (!child.id.startsWith(pathId + "/")) continue;
      const prefix = programDirectory(child.id).slice(programDirectory(pathId).length + 1);
      (item.childData ??= []).push(...child.runtimePaths.map(path => prefix + "/" + path));
    }
    if (this.receiptError && releases.some(r => r.runtimePaths?.length)) {
      item.reason = "无法核对插件运行数据的安装记录，已保留原文件。";
      return item;
    }
    if (retained) {
      if (!reuse) {
        item.reason = "原插件的运行数据来自不同仓库、来源或平台，已保留原文件。";
        return item;
      }
      try {
        item.eligible = eligible.map(r => withRuntime(r, retained.runtimePaths));
        item.target = item.eligible[0];
      } catch (error) { item.reason = errorText(error); return item; }
    }
    const candidates = record ? releases.filter(r => r.version === item.installedVersion) : item.target ? [item.target] : [];
    const official = !entry.community && this.officialReceipts.get(pathId);
    if (official && record && official.version === record.manifest.version && official.repository === entry.repository &&
        official.platform === process.platform && official.arch === process.arch) {
      // A receipt restores offline ownership only, never a target or URL for installing into an empty directory.
      // The cached archive and every installed program file must still match its pinned digest below.
      item.entry = {...entry, preserve:[...new Set([...(entry.preserve ?? []), ...official.preserve])]};
      item.installedArchive = official.sha256;
      if (removing) item.receiptBundledPluginIds = official.bundledPluginIds;
      const reviewed = candidates.find(r => r.sha256 === official.sha256);
      candidates.push({version:official.version, hostRange:reviewed?.hostRange ?? official.hostRange ?? "",
        platform:official.platform, arch:official.arch,
        mutableJson:reviewed?.mutableJson ?? official.mutableJson,
        runtimePaths:reviewed?.runtimePaths ?? official.runtimePaths,
        sha256:official.sha256, dependencies:official.dependencyVersions ?? {}, bundledPluginIds:official.bundledPluginIds});
    }
    const receipt = entry.community && this.communityReceipts.get(pathId);
    const repository = record?.manifest.repository;
    const normalizeRepo = (url: string) => url.replace(/\/$/, "").toLowerCase();
    const source = entry.repository || (receipt && receipt.repository);
    if ((updating || removing) && entry.community && record && source && ((repository != null &&
        (typeof repository !== "string" || normalizeRepo(repository) !== normalizeRepo(source))) ||
        (receipt && receipt.repository && normalizeRepo(receipt.repository) !== normalizeRepo(source)))) {
      item.reason = "已安装插件声明的仓库与社区审核记录不同，请核对来源。";
      return item;
    }
    const local = receipt && shippedReview(entry, pathId, receipt.version, receipt.sha256);
    const listedReceipt = receipt && receipt.repository && source && normalizeRepo(receipt.repository) === normalizeRepo(source) &&
      (receipt.mutableJson?.length || receipt.runtimePaths?.length || candidates.some(r => r.mutableJson?.length || r.runtimePaths?.length) ||
        (local && (local.mutableJson?.length || local.runtimePaths?.length)));
    if ((updating || removing || listedReceipt) && record) {
      const historical = {version: record.manifest.version, platform: process.platform, arch: process.arch, hostRange: "", dependencies: {}};
      if (!updating && receipt && receipt.version !== item.installedVersion) {
        item.reason = "当前版本与本机社区插件安装记录不同，请核对程序文件归属。";
        return item;
      }
      if (receipt && receipt.version === item.installedVersion) {
        // A review may retain only the newest version. A receipt pins the package that actually ran here.
        const approved = candidates.filter(r => r.sha256 === receipt.sha256);
        if (removing) item.receiptBundledPluginIds = receipt.bundledPluginIds ?? approved[0]?.bundledPluginIds;
        candidates.splice(0, candidates.length, ...approved);
        if (!approved.length) candidates.push({...historical, sha256: receipt.sha256, mutableJson:receipt.mutableJson, runtimePaths:receipt.runtimePaths,
          hostRange:receipt.hostRange ?? "", dependencies:receipt.dependencyVersions ?? {}, bundledPluginIds:receipt.bundledPluginIds});
      }
      if (updating || !entry.community) for (const build of this.installedBuilds) {
        if (build.runtimeId === pathId && build.platform === process.platform && build.arch === process.arch &&
            build.version === item.installedVersion) candidates.push({...historical, sha256: build.sha256, recognitionOnly: true});
      }
    }
    if (!candidates.length) {
      if (record) item.reason = "当前安装版本未匹配已验证的发行包，无法确认程序文件归属。";
      else if (releases.some(r => !r.recognitionOnly)) item.reason = "此插件没有适用于当前 WhaleLife 版本的发行包。";
      else {
        const names = new Map([["linux", "Linux"], ["win32", "Windows"], ["darwin", "macOS"], ["any", "任意系统"]]);
        const describe = (platform: string, arch: string) =>
          (names.get(platform) ?? platform) + (arch === "any" ? "（不限架构）" : " " + arch);
        const supported = new Set(entry.verifiedReleases.filter(r => !r.recognitionOnly && compatibleHostFloor(r.hostRange, hostVersion) &&
          (entry.community || (r.platform !== "any" && r.arch !== "any"))).map(r => describe(r.platform, r.arch)));
        item.reason = "WhaleLife 运行在 " + describe(process.platform, process.arch) + " 上，暂无适用的发行包。" +
          (supported.size ? "已验证平台为 " + [...supported].join("、") + "。" : "");
      }
      return item;
    }
    if (entry.community && !record) {
      try { await this.community!.available(runtime.root, pathId, installData(item, item.target!)); }
      catch (error) { item.reason = errorText(error); }
      return item;
    }
    for (const reviewed of candidates) try {
      const proof = receipt || (item.installedArchive ? official : undefined);
      const pinned = proof && proof.version === reviewed.version && proof.sha256 === reviewed.sha256 &&
        proof.repository && repositoryKey(proof.repository) === repositoryKey(entry.repository);
      const shipped = record && shippedReview(entry, pathId, reviewed.version, reviewed.sha256);
      const mutableJson = reviewed.mutableJson ?? (pinned ? proof.mutableJson : undefined) ?? shipped?.mutableJson;
      const paths = reviewed.runtimePaths ?? shipped?.runtimePaths;
      const release = withRuntime({...reviewed, ...(mutableJson?.length && {mutableJson:mutableJsonPaths(mutableJson)}),
        ...(paths?.length && {runtimePaths:runtimePaths(paths, mutableJson)})}, pinned ? proof.runtimePaths : undefined);
      let candidate = release;
      const ownership = inventorySpec(item, release);
      let inspection = await inspectOfficialFiles(runtime.root, ownership, removing);
      if (ownership.recognitionOnly && inspection.state === "blocked" && inspection.reason?.includes("ENOENT")) {
        if (release.inventorySha256 && !release.recognitionOnly) {
          candidate = {...release, inventorySha256: undefined};
          inspection = await inspectOfficialFiles(runtime.root, spec(item, candidate), removing);
        }
        // A fresh target needs no inventory until confirmation, unless old files are still in the directory.
        // An approved inventory distinguishes preserved data from program files without downloading the archive.
        if (!removing && entry.readInventory && (candidate === release || inspection.reason === "尚未取得已验证的发行包") &&
            (record || (this.community && await directoryAt(runtime.root, ownership.directory)))) {
          try {
            const bytes = await entry.readInventory(ownership.sha256);
            await ensureCachedPackage(runtime.root, {sha256:ownership.sha256, sizeBytes:bytes.length},
              write => write(bytes), ".inventory.json");
          } catch (error) {
            item.inventoryUnavailable = true;
            throw error;
          }
          candidate = release;
          inspection = await inspectOfficialFiles(runtime.root, ownership);
        }
      }
      if (removing && inspection.runtimeConflict) item.removalConflict = inspection.reason;
      if (removing && release.runtimePaths?.length && (pinned || (!proof && candidates.length === 1)))
        item.removalRuntime = release.runtimePaths;
      if (inspection.bundledPluginIds) {
        item.bundledPluginIds = inspection.bundledPluginIds;
        item.independentPluginIds = inspection.independentPluginIds;
        candidate = {...candidate, bundledPluginIds:inspection.bundledPluginIds};
      }
      if (updating && record && entry.community && candidate.assetUrl &&
          (receipt ? receipt.sha256 === candidate.sha256 : new Set(candidates.map(r => r.sha256)).size === 1) &&
          inspection.reason === "尚未取得已验证的发行包") {
        // A receipt or a single reviewed hash for the installed version identifies the archive to fetch.
        // apply checks the complete on-disk inventory again before stopping the old version.
        item.existing = candidate;
        item.reason = "";
        break;
      }
      if (!record && candidate.assetUrl && inspection.reason === "尚未取得已验证的发行包" &&
          (updating || (this.community && entry.readInventory))) {
        // The live registry may contain a parent not shipped with this host. Preview only a clean install
        // destination; confirmation verifies the complete download and rechecks the directory before writing.
        if (this.community && entry.readInventory && await directoryAt(runtime.root, ownership.directory))
          throw Error("无法核对已有插件目录，已保留原文件。");
        item.reason = "";
        break;
      }
      if (inspection.state === "installed") {
        if ((inspection.modifiedJson?.length || candidate.runtimePaths?.length) && !candidate.recognitionOnly &&
            item.installedArchive && item.installedArchive !== candidate.sha256) {
          item.reason = "本机安装回执与配置对应的审核包不同，已保留原文件。";
          continue;
        }
        item.installed = true;
        item.installedVersion = candidate.version;
        item.existing = candidate;
        item.verifiedInstalledHash = candidate.sha256;
        item.mutableDigest = inspection.mutableDigest;
        item.modifiedJson = inspection.modifiedJson;
        item.reason = "";
        break;
      } else if (inspection.state === "blocked") item.reason = inspection.reason || "无法确认发行包的程序文件。";
      else if (record) item.reason = "运行中的记录与磁盘文件不一致，请重新扫描后再操作。";
    } catch (error) { item.reason = errorText(error); }
    return item;
  }

  /** Custom programs can leave the runtime only after the user confirms the exact backup snapshot. */
  private async prepareRemoval(item: Item) {
    if (!item.installed || this.receiptError) return;
    // A program backup would otherwise silently exclude the conflicting files.
    if (!item.existing && item.removalConflict) { item.reason = item.removalConflict; return; }
    const {entry, pathId: id, installedVersion:version} = item;
    const receipt = (entry.community ? this.communityReceipts : this.officialReceipts).get(id);
    const reported = this.runtime.records.get(id)!.manifest;
    if (reported.builtin || (receipt && receipt.version !== version) ||
        (receipt?.repository && entry.repository && repositoryKey(receipt.repository) !== repositoryKey(entry.repository))) {
      item.reason = "当前安装与本机插件来源或版本不一致，请核对安装记录。";
      return;
    }
    const loadedChildren = [...this.runtime.records.keys()].filter(child => child.startsWith(id + "/"));
    const independent = new Set([...this.communityReceipts.keys(),...this.officialReceipts.keys()].filter(child => !this.staleChildren.has(child)));
    for (const child of loadedChildren) {
      if (independent.has(child) || item.bundledPluginIds?.includes(child)) continue;
      if (this.community?.managedIds && !this.community.managedIds.has(child)) continue;
      const record = this.runtime.records.get(child)!;
      const standalone = this.entries.find(e => (e.parentId ? e.parentId + "/" + e.id : e.id) === child) ??
        this.reviewedChildren.find(e => e.id === child) ?? shippedChildren.find(e => e.id === child);
      if (!standalone?.repository) continue;
      if (typeof record.manifest.repository === "string") {
        if (repositoryKey(record.manifest.repository) === repositoryKey(standalone.repository)) independent.add(child);
      } else for (const release of standalone.verifiedReleases ?? []) {
        if (release.version !== record.manifest.version || (release.platform !== "any" && release.platform !== process.platform) ||
            (release.arch !== "any" && release.arch !== process.arch)) continue;
        const proof = {directory:programDirectory(child),sha256:release.inventorySha256 ?? release.sha256,
          recognitionOnly:!!release.inventorySha256 || release.recognitionOnly};
        if (await matchesReleaseManifest(this.runtime.root,proof).catch(() => false)) { independent.add(child); break; }
      }
    }
    if (item.existing && ![...(item.independentPluginIds ?? []), ...loadedChildren].some(child =>
      !item.existing!.bundledPluginIds?.includes(child) && !independent.has(child))) return;
    const releases = entry.verifiedReleases.filter(r => r.version === version &&
      (r.platform === process.platform || r.platform === "any") && (r.arch === process.arch || r.arch === "any"));
    const historical = this.installedBuilds.filter(r => r.runtimeId === id && r.version === version &&
      r.platform === process.platform && r.arch === process.arch);
    const sameProject = typeof reported.repository === "string" && !!entry.repository &&
      repositoryKey(reported.repository) === repositoryKey(entry.repository);
    // A marketplace project can retire earlier releases. Its explicit local identity still permits a full backup,
    // without treating the edited build as an approved release for update, badges, or installation.
    if (!receipt && !releases.length && !historical.length && !sameProject) return;
    try {
      const snapshot = await inspectPluginRemoval(this.runtime.root, removalSpec(item));
      const m = snapshot.manifest;
      if (m.id !== id.split("/").at(-1) || m.version !== version ||
          (m.repository != null && (typeof m.repository !== "string" || !entry.repository || repositoryKey(m.repository) !== repositoryKey(entry.repository)))) {
        throw Error("磁盘上的插件 ID、仓库或版本与已收录的安装身份不符，已保留文件。");
      }
      if (!receipt && !m.repository && !item.existing) {
        const proofs = [...releases.map(r => inventorySpec(item,r)), ...historical.map(r => ({...removalSpec(item),sha256:r.sha256,recognitionOnly:true}))];
        let matches = false;
        for (const proof of proofs) if (await matchesReleaseManifest(this.runtime.root,proof).catch(() => false)) { matches = true; break; }
        if (!matches) throw Error("手动安装缺少可核对的仓库或原版插件清单，无法凭同名插件确认来源。");
      }
      // An installed receipt identifies its particular release when the public catalogue now points elsewhere.
      const matching = receipt ? releases.filter(r => r.sha256 === receipt.sha256) : releases;
      const bundled = item.bundledPluginIds ?? receipt?.bundledPluginIds ?? matching.flatMap(r => r.bundledPluginIds ?? []);
      item.bundledPluginIds = [...new Set(bundled)];
      const other = [...new Set([...snapshot.childIds,...loadedChildren])].filter(child => !item.bundledPluginIds!.includes(child));
      item.independentPluginIds = snapshot.programChildIds.filter(child => !item.bundledPluginIds!.includes(child) && independent.has(child));
      item.extraPluginIds = other.filter(child => !independent.has(child));
      item.removal = snapshot;
      item.reason = "";
    } catch (error) { item.reason = errorText(error); }
  }

  private dependents(item: Item, restored?: Item) {
    const runtime = this.runtime, owned = new Set([item.pathId, ...(item.bundledPluginIds ?? item.existing?.bundledPluginIds ?? []), ...(item.extraPluginIds ?? [])]);
    const community = item.entry.community;
    const dependencyIds = owned;
    const services = new Set(community ? [...owned, item.entry.id] : [item.entry.id]);
    if (!item.pathId.includes("/"))
      for (const name of runtime.records.get(item.pathId)?.provided ?? []) services.add(name);
    const result = new Map<string, string>();
    const nameOf = (id: string) => this.communityReceipts.get(id)?.name ?? this.officialReceipts.get(id)?.name ??
      runtime.records.get(id)?.manifest.name ?? id;
    for (const id of item.independentPluginIds ?? []) result.set(id, nameOf(id));
    for (const receipts of [this.communityReceipts,this.officialReceipts]) for (const id of receipts.keys())
      if (id.startsWith(item.pathId + "/") && !this.staleChildren.has(id)) result.set(id, nameOf(id));
    for (const receipt of this.unscannedDependents)
      if (!owned.has(receipt.id) && receipt.dependencies.some(id => owned.has(id))) result.set(receipt.id, receipt.name);
    for (const record of runtime.records.values()) {
      if (record.manifest.builtin || owned.has(record.id)) continue;
      const stored = this.communityReceipts.get(record.id) ?? this.officialReceipts.get(record.id);
      const receipt = stored?.version === record.manifest.version ? stored : undefined;
      if (receipt?.dependencies.some(id => dependencyIds.has(id))) {
        result.set(record.id, receipt.name);
        continue;
      }
      const declared = this.entries.find(e => (e.parentId ? e.parentId + "/" + e.id : e.id) === record.id);
      // The restored release may predate a dependency just added in the new catalog metadata.
      const dependsOnPackage = (id: string) => owned.has(id) || id === item.entry.id;
      const needs = restored && restored.pathId === record.id ? Object.keys(restored.existing!.dependencies).some(dependsOnPackage) :
        !receipt && declared?.requiredPlugins.some(dependsOnPackage);
      const consumes = (name: string) => {
        if (community || item.removal) {
          // A child's services are private to its own subtree; an unrelated root can provide the same name.
          for (let at = record; at; at = at.parent) if (at.local?.has(name)) return owned.has(at.id);
          const provider = runtime.services.get(name);
          if (provider) return owned.has(provider.owner);
        }
        return services.has(name);
      };
      if (record.id.startsWith(item.pathId + "/") || needs ||
          [...(record.manifest.depends ?? []), ...(record.dependencies ?? [])].some(consumes))
        result.set(record.id, declared?.name ?? record.manifest.name ?? record.id);
    }
    return result;
  }

  private plan(item: Item, items: Map<string, Item>, updateVersion?: string, removing = false) {
    const steps: Step[] = [];
    let reason = item.reason, upgradeUrl = "";
    const card = this.cards.find(card => card.id === item.entry.id);
    const add = (part: Item, action: Step["action"], release: Release) =>
      steps.push({ id: part.entry.id, name: part.entry.name, version: release.version, action });
    const update = updateVersion !== undefined;
    const selected = update ? item.eligible.find(r => r.version === updateVersion) : item.target;
    if (update) {
      if (!item.installed || !item.existing) reason ||= "无法确认已安装的程序文件归属，保留当前版本。";
      else if (!selected || compare(selected.version, item.installedVersion!) <= 0) reason = "没有此已审核且适合本机的新版。";
      else if (item.modifiedJson?.some(path => !selected.mutableJson?.includes(path)))
        reason = "新版未审核同路径配置，已保留原文件：" + item.modifiedJson.filter(path => !selected.mutableJson?.includes(path)).join("、");
      else reason ||= this.reverseConstraint(item, selected, items);
    }
    if (!update && item.installed && (item.existing || item.removal)) {
      const used = this.dependents(item);
      if (this.receiptError) reason = this.receiptError;
      else if ((item.entry.community || removing) && item.pathId.includes("/")) {
        for (const parent of items.values()) {
          if (!item.pathId.startsWith(parent.pathId + "/")) continue;
          const missingArchive = parent.reason === "尚未取得已验证的发行包" || parent.reason.startsWith("ENOENT");
          // The verified archive still identifies its children when an unrelated parent program was edited.
          const bundled = parent.bundledPluginIds ?? parent.existing?.bundledPluginIds ?? (missingArchive ? parent.receiptBundledPluginIds : undefined);
          if (bundled?.includes(item.pathId)) reason = "此子插件随" + parent.entry.name + "发行，请从父插件管理卸载。";
          else if (!bundled)
            reason = "无法核对" + parent.entry.name + "的已装发行包，不能确认此子插件可单独卸载。";
          if (reason) break;
        }
      }
      if (!reason && used.size) reason = "请先卸载依赖它的插件：" + [...new Set(used.values())].join("、") + "。";
      if (!reason) steps.push({id:item.entry.id, name:item.entry.name, version:item.installedVersion!, action:"uninstall"});
    } else if (!reason && selected) {
      try {
        const requirements = new Map<Item, Requirement[]>();
        // Gather all consumers' constraints before choosing a shared dependency's release.
        for (const [part, dependencies] of dependencyOrder(item, items, update).reverse()) {
          const replacing = update && part === item;
          const required = requirements.get(part) ?? [];
          const installed = part.installedVersion;
          const mismatch = installed && required.find(r => !satisfies(installed, r));
          if (mismatch) {
            upgradeUrl = this.cards.find(c => c.id === part.entry.id)?.installation ?? part.entry.repository;
            const instruction = compare(installed, mismatch.version) < 0 ? "请先升级" + part.entry.name + "至 " + mismatch.version + (mismatch.minimum ? " 或更高版本" : " 版本")
              : part.entry.name + "与本插件的已验证组合要求 " + mismatch.version;
            throw Error(instruction + "（当前 " + installed + "）。");
          }
          const release = replacing ? selected : part.installed ? part.existing
            : part.eligible.find(r => required.every(rule => satisfies(r.version, rule)));
          if (part.reason || !release) throw Error(part.entry.name + "：" + (part.reason || "没有同时符合依赖要求的已验证发行包。"));
          if (part.installed && !compatibleHostFloor(release.hostRange, hostVersion))
            throw Error(part.entry.name + "的已安装版本尚未验证适用于当前 WhaleLife。");
          if (!replacing && part.installed && part.enabled && !part.active)
            throw Error("请先在插件管理中恢复" + part.entry.name + "，再重试。");
          add(part, replacing ? "update" : !part.installed ? "install" : part.enabled ? "reuse" : "enable", release);
          for (const [id, dependency] of dependencies) {
            const version = release.dependencies[id];
            if (!version) throw Error("发行清单缺少依赖版本：" + id);
            const rules = requirements.get(dependency) ?? [];
            const minimum = parentOf(part.pathId) === dependency.pathId &&
              (!part.entry.community || release.parentCompatibility === "minimum");
            rules.push({ version, minimum });
            requirements.set(dependency, rules);
          }
        }
        steps.reverse();
      } catch (error) { reason = errorText(error); steps.length = 0; }
    }
    const action = reason || !steps.length ? null : update ? "update" : item.installed ? "uninstall" : "install";
    const components = steps.flatMap(step => {
      const parts = (step.action === "install" || step.action === "update") && releaseFor(items.get(step.id)!, step.version).composition;
      return parts ? [{ name: parts.name, version: parts.version, repository: parts.zipPart.repository }] : [];
    });
    const verbs = { install: "安装", uninstall: "卸载", enable: "启用", reuse: "沿用", update: "更新" };
    const label = steps.filter(s => s.action !== "reuse").map(s =>
      verbs[s.action] + (/^[A-Za-z]/.test(s.name) ? " " : "") + s.name + (s.id === "bilibili" ? "插件" : "")).join("并");
    const planKey = action ? createHash("sha256").update(JSON.stringify([item.entry.id, action,
      ...(item.removal ? [item.pathId, item.removal.fingerprint, item.extraPluginIds, item.bundledPluginIds,
        (item.entry.community ? this.communityReceipts : this.officialReceipts).get(item.pathId)?.sha256] : []),
      ...(update ? [item.existing?.sha256, item.installedVersion, item.pathId, item.entry.repository] : []),
      ...(update && item.existing?.mutableJson?.length ? [item.existing.mutableJson, item.mutableDigest, item.installedArchive] : []),
      ...(item.existing?.runtimePaths?.length || item.removalRuntime?.length ?
        [item.existing?.runtimePaths ?? item.removalRuntime, item.entry.repository, item.installedArchive] : []),
      steps.map(s => { const p = items.get(s.id)!, r = releaseFor(p, s.version); return [s, p.enabled, p.active, r?.sha256,
        ...(p.childData?.length ? [p.childData] : []),
        ...(r?.mutableJson?.length && !update && !p.entry.community ? [r.mutableJson] : []),
        ...(r?.runtimePaths?.length && !update && !p.entry.community ? [r.runtimePaths] : []),
        ...(p.entry.community || update ? [p.entry.repository, r] : [])]; })])).digest("hex") : "";
    return { id: item.entry.id, runtimeId: item.pathId, name: item.entry.name, description: card?.description, repository: item.entry.repository,
      installation: card?.installation, version: updateVersion ?? item.target?.version ?? item.installedVersion ?? null,
      installedVersion: item.installedVersion ?? null, installed: item.installed, recognized: Boolean(item.existing),
      enabled: item.installed && item.enabled,
      status: this.runtime.records.get(item.pathId)?.status ?? null,
      action, label, steps, components, reason, upgradeUrl, planKey,
      ...(item.removal && {removalBackup:{directory:pluginRemovalBackups, fileCount:item.removal.fileCount,
        extraPlugins:(item.extraPluginIds ?? []).map(id => ({id,name:String(this.runtime.records.get(id)?.manifest.name ?? item.removal!.childNames[id] ?? id)}))}}),
      bundledPlugins:(item.bundledPluginIds ?? item.existing?.bundledPluginIds ?? [])
        .map(id => ({id, name:String(this.runtime.records.get(id)?.manifest.name ?? id)})) };
  }

  private reverseConstraint(item: Item, target: Release, items: Map<string, Item>) {
    if (this.receiptError) return "无法读取社区插件的安装记录，确认依赖关系后才能更新。";
    for (const record of this.runtime.records.values()) {
      if (record.id === item.pathId || item.existing?.bundledPluginIds?.includes(record.id)) continue;
      const stored = this.communityReceipts.get(record.id) ?? this.officialReceipts.get(record.id);
      const receipt = stored?.version === record.manifest.version ? stored : undefined;
      const dependent = [...items.values()].find(p => p.pathId === record.id);
      if (!(receipt ? receipt.dependencies.includes(item.pathId) : dependent?.entry.requiredPlugins.includes(item.entry.id))) continue;
      const official = receipt ? receipt === this.officialReceipts.get(record.id) : dependent && !dependent.entry.community;
      const source = dependent?.entry ?? this.reviewedChildren.find(child => child.id === record.id);
      const installedHash = receipt?.sha256 ?? (!official ? dependent?.verifiedInstalledHash : undefined);
      const sameRepository = !receipt?.repository || receipt.repository === source?.repository;
      const releases = source?.verifiedReleases?.filter(r => r.version === record.manifest.version && sameRepository &&
        (!installedHash || r.sha256 === installedHash) && (r.platform === process.platform || r.platform === "any") &&
        (r.arch === process.arch || r.arch === "any")) ?? [];
      const recorded = receipt?.dependencyVersions?.[item.pathId];
      const pins = recorded ? new Set([recorded]) : new Set(releases.map(r => r.dependencies[item.entry.id] ?? r.dependencies[item.pathId]));
      const [version] = pins;
      // Old receipts carry a dependency version but no range policy. Only a current review of the same bytes can relax it.
      const approved = releases.filter(r => compatibleHostFloor(r.hostRange, hostVersion));
      const minimum = parentOf(record.id) === item.pathId && (!!official || (!!installedHash && approved.length > 0 &&
        approved.every(r => r.parentCompatibility === "minimum" && r.dependencies[item.pathId] === version)));
      if (pins.size !== 1 || !version || !satisfies(target.version, {version, minimum})) {
        const name = receipt?.name ?? dependent?.entry.name ?? record.id;
        return name + "依赖当前插件，尚未验证它能配合 v" + target.version + " 使用。";
      }
    }
    return "";
  }

  private async snapshot(updating = false, uninstallId?: string) {
    const target = uninstallId === undefined ? undefined : this.entries.find(e => e.id === uninstallId);
    const removing = target !== undefined;
    await this.runtime.pluginState.load();
    this.unscannedDependents = [];
    this.staleChildren.clear();
    try {
      const receipts = await readPackageInstalls(this.runtime.root);
      this.communityReceipts = receipts.community;
      this.officialReceipts = receipts.official;
      this.retained = receipts.retained;
      this.receiptError = "";
      if (removing) {
        const targetId = target!.parentId ? target!.parentId + "/" + target!.id : target!.id;
        for (const receipt of [...receipts.community.values(), ...receipts.official.values()]) {
          if (receipt.id.startsWith(targetId + "/") && !await receiptHasProgram(this.runtime.root,receipt)) {
            this.staleChildren.set(receipt.id,receipt);
            continue;
          }
          if (!receipt.dependencies.length || this.runtime.records.has(receipt.id)) continue;
          if (await receiptHasProgram(this.runtime.root,receipt)) this.unscannedDependents.push(receipt);
        }
      }
    } catch {
      this.communityReceipts.clear();
      this.officialReceipts.clear();
      this.retained = undefined;
      this.receiptError = "无法读取社区插件的安装记录，确认依赖关系后才能卸载。";
    }
    // Removal needs the target's own inventory and its ancestors' ownership. Other consumers
    // are checked against their receipts, catalog declarations and live service dependencies.
    const fullId = (e: Entry) => e.parentId ? e.parentId + "/" + e.id : e.id;
    const entries = target ? this.entries.filter(e => e === target || fullId(target).startsWith(fullId(e) + "/")) : this.entries;
    // A failed inspection must not release the read lock while sibling reads are still in flight.
    const inspected = await Promise.allSettled(entries.map(entry => this.inspect(entry, updating, removing)));
    const items = inspected.map(result => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    });
    if (target) {
      const selected = items.find(item => item.entry.id === target.id)!;
      await this.prepareRemoval(selected);
    }
    return new Map(items.map(item => [item.entry.id, item]));
  }

  private async resumeAffected(ids: string[]) {
    const runtime = this.runtime;
    let waiting = ids.filter(id => runtime.records.get(id)?.status !== "active");
    while (waiting.length) {
      const pending: string[] = [];
      for (const id of waiting) {
        const record = runtime.records.get(id);
        if (!record) throw Error("更新前运行的插件未被重新加载：" + id);
        if (record.status === "active") continue;
        const loaded = await runtime.loadPath(id);
        if (loaded.status === "failed") throw Error(id + "：" + loaded.error);
        if (loaded.status !== "active") pending.push(id);
      }
      if (pending.length === waiting.length) throw Error("无法恢复更新前运行的插件：" + pending.join("、"));
      waiting = pending;
    }
  }

  // Inspection keeps receipt, dependency and removal scratch state. Do not share it
  // with the pending apply or a parallel reader, even on the same store instance.
  private read<T>(query: (view: PluginPackages) => Promise<T>) {
    return this.runtime.managePackages(() => query(new PluginPackages(this.runtime, this.entries,
      this.installedBuilds, this.cards, this.community, this.reviewedChildren)), "read");
  }

  async uninstallPlan(id: string) {
    return this.read(async view => {
      const items = await view.snapshot(false, id), item = items.get(id);
      if (!item?.installed) throw Object.assign(Error("未找到已安装的插件，请刷新插件管理。"), {status:409});
      return view.plan(item, items, undefined, true);
    });
  }

  async updatePlan(id: string, version: string) {
    return this.read(async view => {
      const items = await view.snapshot(true), item = items.get(id);
      if (!item) throw Object.assign(Error("未找到可更新的插件。"), {status:409});
      const plan = view.plan(item, items, version);
      if (plan.action === "update") {
        try { await checkPackageUpdate(this.runtime.root, inventorySpec(item, item.existing!), spec(item, releaseFor(item, version)), "preview"); }
        catch (error) { return {...plan, action:null, planKey:"", steps:[], reason:errorText(error)}; }
      }
      return plan;
    });
  }

  async compatibleUpdateVersions(ids: ReadonlySet<string>) {
    return this.read(async view => {
      const items = await view.snapshot(true);
      const versions = new Map<string, string>();
      for (const id of ids) {
        const current = items.get(id);
        if (!current?.installed) continue;
        // Preview the replacement using the install planner's host, platform and dependency checks.
        // This plan stays local to the query and never authorizes replacing the installed files.
        const replacement = { ...current, installed: false, installedVersion: undefined, existing: undefined, reason: "" };
        const preview = new Map(items).set(id, replacement);
        const checked = new Set<string>();
        for (const target of current.eligible) {
          // Confirmation selects the first eligible build of the requested version.
          if (checked.has(target.version)) continue;
          checked.add(target.version);
          replacement.eligible = [target];
          replacement.target = target;
          if (!view.reverseConstraint(current, target, items) && view.plan(replacement, preview).action === "install") {
            versions.set(id, target.version);
            break;
          }
        }
      }
      return versions;
    });
  }

  async list() {
    return this.read(async view => {
      const items = await view.snapshot();
      const plugins = [...items.values()].map(item => view.plan(item, items));
      const recognized = new Set(plugins.filter(p => p.installed && p.recognized).map(p => p.runtimeId));
      // Manually distributed builds can prove authorship without supplying a package management plan.
      for (const build of this.installedBuilds) {
        const record = this.runtime.records.get(build.runtimeId);
        if (!record || record.manifest.version !== build.version || build.platform !== process.platform ||
          build.arch !== process.arch || recognized.has(build.runtimeId)) continue;
        const files = await inspectOfficialFiles(this.runtime.root, {
          directory: "plugins/" + build.runtimeId.split("/").join("/sub/"), sha256: build.sha256, recognitionOnly: true,
        });
        if (files.state === "installed") recognized.add(build.runtimeId);
      }
      const incomplete = [...items.values()].some(item => item.inventoryUnavailable && !recognized.has(item.pathId));
      return { plugins, recognizedRuntimeIds: [...recognized], ...(incomplete && {incomplete:true}) };
    });
  }
  async apply(input: { id?: unknown; action?: unknown; version?: unknown; planKey?: unknown }, guard?: () => void) {
    return this.runtime.managePackages(async () => {
      const signal = this.runtime.packageSignal;
      signal.throwIfAborted();
      guard?.();
      const updating = input?.action === "update";
      const progress = this.runtime.packageProgress;
      const entry = this.entries.find(e => e.id === input?.id);
      if (entry && (input.action === "install" || input.action === "update" || input.action === "uninstall"))
        progress.begin({ id: entry.parentId ? entry.parentId + "/" + entry.id : entry.id, name: entry.name, action: input.action });
      if (updating && typeof input?.version !== "string") throw Object.assign(Error("请确认目标版本。"), {status:409});
      const runtime = this.runtime, items = await this.snapshot(updating, input?.action === "uninstall" && typeof input.id === "string" ? input.id : undefined);
      const item = typeof input?.id === "string" && items.get(input.id);
      if (!item) throw Error("请选择官方目录内的插件。");
      const plan = this.plan(item, items, updating ? input.version as string : undefined, input?.action === "uninstall");
      if (!plan.action || input.action !== plan.action || input.planKey !== plan.planKey)
        throw Object.assign(Error(plan.reason || "安装状态已变化，请刷新并确认新的操作。"), { status: 409 });
      const undo: Array<{ label: string; run: () => Promise<void> }> = [];
      let stage = "";
      let finishCommit: (() => void) | undefined;
      let replacement: Awaited<ReturnType<typeof replaceOfficialFiles>> | undefined;
      let removalBackupPath: string | undefined;
      const transactionId = updating ? randomUUID() : undefined;
      let journal: Awaited<ReturnType<typeof import("./package-update-journal.ts").beginUpdateDependencies>>;
      const finishJournal = async () => {
        if (journal) await journal.finish().catch(error => runtime.logger.warn("插件事务记录清理失败", {id:item.pathId, error}));
      };
      const stop = async (p: Item) => { if (runtime.records.has(p.pathId)) await runtime.stop(p.pathId); };
      const activate = async (p: Item) => {
        const loaded = await runtime.loadPath(p.pathId);
        if (loaded?.status !== "active") throw Error(loaded?.error ?? "插件未能启用");
      };
      const forget = (p: Item, release: Release) => {
        for (const id of [p.pathId, ...(release.bundledPluginIds ?? [])]) runtime.records.delete(id);
      };
      try {
        // Acquire all missing packages before enabling dependencies or touching the plugin directories.
        const transfers = new Map<string, ReturnType<typeof progress.transfer>>();
        for (const step of plan.steps) {
          if (step.action !== "install" && step.action !== "update") continue;
          const target = releaseFor(items.get(step.id)!, step.version);
          const parts = target.composition;
          if (parts || target.assetUrl) transfers.set(step.id, progress.transfer(
            parts ? parts.packagePart.sizeBytes + parts.zipPart.sizeBytes : target.sizeBytes ?? 0));
        }
        const old = updating ? item.existing : undefined;
        const oldTransfer = old && (item.entry.community || item.modifiedJson?.length) &&
          !old.recognitionOnly && old.assetUrl && old.sizeBytes ? progress.transfer(old.sizeBytes) : undefined;
        for (const step of plan.steps) {
          if (step.action !== "install" && step.action !== "update") continue;
          const p = items.get(step.id)!;
          const target = releaseFor(p, step.version);
          if (target.composition) {
            stage = step.name + " · 下载并校验发行包和 " + target.composition.name;
            if (!target.sizeBytes || !target.inventorySha256 || !/^[a-f0-9]{64}$/.test(target.inventorySha256))
              throw Error("发行清单缺少完整安装包的校验信息。");
            let inventory: Buffer;
            try { inventory = readFileSync(new URL("../market/inventories/" + target.inventorySha256 + ".json", import.meta.url)); }
            catch (error: any) {
              if (error.code !== "ENOENT") throw error;
              const { readOfficialInventory } = await import("./official-update-registry.ts");
              inventory = await readOfficialInventory(target.inventorySha256, signal);
            }
            if (createHash("sha256").update(inventory).digest("hex") !== target.inventorySha256) throw Error("发行文件清单校验失败。");
            const { ensureComposedOfficialPackage } = await import("./official-package-composition.ts");
            await ensureComposedOfficialPackage(runtime.root, { ...target.composition, inventory, sha256: target.sha256, sizeBytes: target.sizeBytes }, signal, transfers.get(step.id));
          } else if (target.assetUrl) {
            stage = step.name + " · 下载并校验发行包";
            if (!target.sizeBytes) throw Error("发行清单缺少安装包大小。");
            await ensureOfficialPackage(runtime.root, { repository: p.entry.repository, assetUrl: target.assetUrl,
              sha256: target.sha256, sizeBytes: target.sizeBytes }, signal, transfers.get(step.id));
          }
          progress.stage("verifying");
          if (p.entry.community) await this.community!.verify(runtime.root, p.entry, target);
        }
        if (updating) {
          stage = item.entry.name + " · 核对原版本";
          const old = item.existing!;
          if (oldTransfer && old.assetUrl && old.sizeBytes) {
            await ensureOfficialPackage(runtime.root, {repository:item.entry.repository, assetUrl:old.assetUrl,
              sha256:old.sha256, sizeBytes:old.sizeBytes}, signal, oldTransfer);
            if (item.entry.community) await this.community!.verify(runtime.root,item.entry,old);
          }
          const before = await inspectOfficialFiles(runtime.root, inventorySpec(item, old));
          if (before.state !== "installed") throw Error(before.reason || "已安装文件发生变化，请重新确认。");
          item.mutableDigest = before.mutableDigest;
          await checkPackageUpdate(runtime.root, inventorySpec(item, old), spec(item, releaseFor(item, input.version as string)), "apply");
        }
        // Downloads may take minutes. Recheck the files of dependencies before enabling or relying on them.
        for (const step of plan.steps) {
          if (step.action !== "enable" && step.action !== "reuse") continue;
          const part = items.get(step.id)!, release = releaseFor(part, step.version);
          stage = step.name + " · 核对已安装依赖";
          const state = await inspectOfficialFiles(runtime.root, inventorySpec(part, release));
          if (state.state !== "installed") throw Error(state.reason || "已安装文件发生变化，请重新确认。");
          if (part.entry.community) await this.community!.verify(runtime.root, part.entry, release);
        }
        signal.throwIfAborted();
        finishCommit = runtime.beginPackageCommit();
        await runtime.drainPackageReaders();
        // Recheck authorization after all downloads and outstanding list reads.
        signal.throwIfAborted();
        guard?.();
        progress.stage("applying");
        if (transactionId) {
          const changes = plan.steps.flatMap(step => {
            if (step.action !== "install" && step.action !== "enable") return [];
            const p = items.get(step.id)!, r = releaseFor(p, step.version);
            return [{id:p.pathId, action:step.action, enabled:p.enabled, mayRemove:!this.dependents(p,item).size,
              files:spec(p,r), dependencies:Object.keys(r.dependencies).map(id => items.get(id)?.pathId ?? id),
              bundled:r.bundledPluginIds ?? []}];
          });
          if (changes.length) {
            stage = item.entry.name + " · 保存依赖恢复记录";
            const {beginUpdateDependencies} = await import("./package-update-journal.ts");
            journal = await beginUpdateDependencies(runtime.root,transactionId,item.pathId,
              releaseFor(item,input.version as string).sha256,changes);
          }
        }
        for (const step of plan.steps) {
          signal.throwIfAborted();
          if (step.action === "reuse") continue;
          const p = items.get(step.id)!;
          const release = releaseFor(p, step.version);
          if (step.action === "uninstall") {
            stage = step.name + (p.removal ? " · 核验备份并卸载程序文件" : " · 卸载程序文件");
            const owned = [p.pathId, ...(p.bundledPluginIds ?? release?.bundledPluginIds ?? []), ...(p.extraPluginIds ?? [])];
            const active = [...runtime.records.values()].filter(record => record.status === "active").map(record => record.id as string);
            if (owned.some(id => active.includes(id))) {
              undo.push({label:"恢复" + step.name + "和原运行状态", run:() => this.resumeAffected(active)});
              for (const id of owned) if (runtime.records.get(id)?.status === "active") await runtime.stop(id);
            }
            const expected = (p.entry.community ? this.communityReceipts : this.officialReceipts).get(p.pathId);
            const commit = async () => {
              const removal = removalSpec(p);
              const paths = await existingRuntimePaths(runtime.root, removal.directory, removal.runtimePaths);
              await removePackageInstall(runtime.root,p.pathId,expected,!!p.entry.community,new Set(owned),this.staleChildren,
                paths.length ? {id:p.pathId,repository:p.entry.repository,community:!!p.entry.community,
                  platform:process.platform,arch:process.arch,runtimePaths:paths} : undefined);
            };
            if (p.removal) removalBackupPath = await applyPluginRemoval(runtime.root,removalSpec(p),p.removal.fingerprint,commit);
            else await uninstallOfficialFiles(runtime.root,inventorySpec(p,release),commit);
            for (const id of owned) runtime.records.delete(id);
            continue;
          }
          const files = spec(p, release);
          if (journal && (step.action === "enable" || step.action === "install")) await journal.start(p.pathId);
          stage = step.name + " · " + ({ install: "安装程序文件", enable: "启用依赖", update: "替换程序文件" }[step.action]);
          if (step.action === "update") {
            const old = p.existing!;
            const active = [...runtime.records.values()].filter(record => record.status === "active").map(record => record.id as string);
            const independentChildren = [...runtime.records.keys()].filter(id =>
              id.startsWith(p.pathId + "/") && !old.bundledPluginIds?.includes(id));
            const conditional = p.entry.community ? [] : release.conditionalBundledPluginIds ?? [];
            const previouslyAbsent = new Set(conditional.filter(id => !runtime.records.has(id)));
            let affected: string[] = [];
            const clearTree = () => {
              for (const id of runtime.records.keys()) if (id === p.pathId || id.startsWith(p.pathId + "/")) runtime.records.delete(id);
            };
            undo.push({label: "恢复" + step.name + " v" + old.version + "和原启停状态", run: async () => {
              await stop(p);
              clearTree();
              if (replacement) {
                await replacement.rollback();
                if (replacement.cleanupWarning) runtime.logger.warn("插件已恢复，备份清理提示", {id:p.pathId, message:replacement.cleanupWarning});
              }
              const restored = await runtime.loadPath(p.pathId);
              if (restored?.manifest.version !== old.version || (p.active && restored.status !== "active"))
                throw Error(restored?.error || "原版本未能恢复。");
              await this.resumeAffected(affected);
            }});
            try { await stop(p); }
            finally { affected = active.filter(id => id !== p.pathId && runtime.records.get(id)?.status !== "active"); }
            clearTree();
            replacement = await replaceOfficialFiles(runtime.root, inventorySpec(p, old), files, transactionId);
            signal.throwIfAborted();
            stage = step.name + " · 加载新版";
            const loaded = await runtime.loadPath(p.pathId);
            if (loaded?.manifest.version !== release.version || loaded.status !== (p.enabled ? "active" : "stopped"))
              throw Error(loaded?.error ?? "新版未能按原启停状态加载。");
            for (const id of independentChildren) {
              if (!runtime.records.has(id)) throw Error("新版无法继续加载已安装的独立子插件：" + id);
            }
            for (const id of release.bundledPluginIds ?? []) {
              const child = runtime.records.get(id);
              if (!child && previouslyAbsent.has(id)) {
                // Some hosts use the parent's built-in integration and never register its legacy child.
                // An omitted sub list enables automatic discovery, so only an explicit exclusion applies.
                const declared = runtime.records.get(parentOf(id))?.manifest.sub;
                if (Array.isArray(declared) && !declared.includes(id.slice(id.lastIndexOf("/") + 1))) continue;
              }
              if (!child || (conditional.includes(id) && child.status === "failed") ||
                  (p.enabled && runtime.pluginState.enabled(id) && child.status !== "active"))
                throw Error("子插件未就绪：" + id + " " + (child?.error || ""));
            }
            // Children explicitly retired by the verified bundle disappear. Every independent consumer must return.
            const retired = (old.bundledPluginIds ?? []).filter(id => !release.bundledPluginIds?.includes(id));
            await this.resumeAffected(affected.filter(id => !retired.includes(id)));
            signal.throwIfAborted();
            continue;
          }
          if (step.action === "install") {
            if (p.entry.community) {
              await this.community!.available(runtime.root, p.pathId, installData(p, release), true);
              const slash = p.pathId.lastIndexOf("/");
              if (slash >= 0) {
                const parent = runtime.records.get(p.pathId.slice(0, slash)), leaf = p.pathId.slice(slash + 1);
                if (parent?.status !== "active" || (Array.isArray(parent.manifest.sub) && !parent.manifest.sub.includes(leaf)))
                  throw Error("父插件尚未启用或没有声明可加载这个子插件。");
              }
            }
            await installOfficialFiles(runtime.root, files);
            undo.push({ label: "撤回新装的" + step.name, run: async () => {
              const used = this.dependents({ ...p, existing: release }, updating ? item : undefined);
              if (used.size) throw Error("仍有插件依赖：" + [...new Set(used.values())].join("、"));
              await stop(p);
              await uninstallOfficialFiles(runtime.root, files);
              forget(p, release);
            } });
          }
          if (!p.enabled) {
            await runtime.pluginState.setEnabled(p.pathId, true);
            undo.push({ label: "恢复" + step.name + "的停用状态", run: async () => {
              await runtime.pluginState.setEnabled(p.pathId, false);
              await stop(p);
              if (p.installed) await runtime.loadPath(p.pathId);
            } });
          }
          stage = step.name + " · 启用插件";
          signal.throwIfAborted();
          await activate(p);
          if (p.entry.community) for (const id of release.bundledPluginIds ?? []) {
            const child = runtime.records.get(id);
            if (!child || (runtime.pluginState.enabled(id) && child.status !== "active"))
              throw Error(`子插件 ${id} 未就绪：${child?.error || "未能加载"}`);
          }
          signal.throwIfAborted();
        }
        if (plan.action === "install" || updating) {
          if (!updating) await runtime.resumeBlocked();
          stage = item.entry.name + " · 保存安装记录";
          const community: CommunityInstallReceipt[] = [], official: OfficialInstallReceipt[] = [];
          for (const step of plan.steps) {
            if (step.action !== "install" && step.action !== "update") continue;
            const p = items.get(step.id)!, release = releaseFor(p, step.version);
            const dependencyVersions = Object.fromEntries(Object.entries(release.dependencies)
              .map(([id, version]) => [items.get(id)?.pathId ?? id, version]));
            const retained = withRuntime(release, step.action === "update" ? p.existing?.runtimePaths : undefined);
            const receipt = {id:p.pathId, name:p.entry.name, version:step.version, sha256:release.sha256, hostRange:release.hostRange,
              ...(retained.runtimePaths?.length && {runtimePaths:retained.runtimePaths}),
              ...(release.mutableJson !== undefined && {mutableJson:mutableJsonPaths(release.mutableJson)}),
              dependencies:Object.keys(dependencyVersions), dependencyVersions, ...(transactionId ? {transactionId} : {})};
            if (p.entry.community) community.push({...receipt, repository:p.entry.repository, bundledPluginIds:release.bundledPluginIds ?? []});
            else official.push({...receipt, repository:p.entry.repository, platform:process.platform, arch:process.arch,
              bundledPluginIds:release.bundledPluginIds ?? [], preserve:p.entry.preserve ?? []});
          }
          await recordPackageInstalls(runtime.root, community, official);
        }
        if (replacement) {
          // The receipt and runtime have committed; a leftover backup is a cleanup issue, not a failed update.
          await replacement.commit().catch(error => runtime.logger.warn("插件更新后备份清理失败", {id:item.pathId, error}));
          await finishJournal();
          return {ok:true, message:item.entry.name + "已更新到 v" + plan.version + "，配置和数据已保留。"};
        }
        if (removalBackupPath) {
          runtime.logger.info("插件卸载备份已保存", {id:item.pathId, backupPath:removalBackupPath});
          return {ok:true, backupPath:removalBackupPath,
            message:item.entry.name + "已卸载，配置和数据已保留。程序备份位于实例目录下的 " + removalBackupPath};
        }
        return { ok: true, message: item.entry.name + (plan.action === "install" ? "已安装并启用。" : "已卸载，配置和数据已保留。") };
      } catch (error) {
        if (undo.length) progress.stage("rollback");
        const rolledBack: string[] = [], failed: string[] = [];
        for (const change of undo.reverse()) {
          try { await change.run(); rolledBack.push(change.label); }
          catch (failure) { failed.push(change.label + "：" + errorText(failure)); }
        }
        const detail = failed.length ? "。以下改动未能自动撤回：" + failed.join("；") : "";
        if (!failed.length) await finishJournal();
        throw Object.assign(Error(stage + "失败：" + errorText(error) + detail), { rolledBack });
      } finally {
        finishCommit?.();
      }
    }, "prepare");
  }
}

export class OfficialPlugins extends PluginPackages {
  static forRemoval(runtime: Runtime, community: readonly ReviewedChild[] = []) {
    return new OfficialPlugins(runtime, registry.plugins, registry.installedBuilds, cards, undefined, community);
  }

  static forUpdate(runtime: Runtime, entries: Entry[], reviewedChildren: readonly ReviewedChild[]) {
    return new OfficialPlugins(runtime, entries, registry.installedBuilds, cards, undefined, reviewedChildren);
  }
}
