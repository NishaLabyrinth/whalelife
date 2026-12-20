/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { CommunityPackages, type ReviewedCommunityEntry } from "./community-packages.ts";
import { readPublishedCommunityReviews, reviewedCommunityEntries } from "./community-reviews.ts";
import { OfficialPlugins, type PackageEntry } from "./official-plugins.ts";
import { officialUpdateEntries, readOfficialUpdateEntries } from "./official-update-registry.ts";
import type { MarketplaceItem, MarketplaceRequest } from "./plugin-api.ts";
import { PluginUpdates } from "./plugin-updates.ts";
import type { Runtime } from "./runtime.ts";

export type MarketPlan = {
  key: string;
  name: string;
  steps: { id: string; name: string; action: "install" | "enable" | "update" | "reuse"; version: string }[];
  manualOnly?: boolean;
};

const catalog = JSON.parse(readFileSync(new URL("../market/catalog.json", import.meta.url), "utf8"));
const localReviews = reviewedCommunityEntries(catalog, () => {});
const runtimeId = (p: PackageEntry) => p.parentId ? p.parentId + "/" + p.id : p.id;
const stale = () => Error("发行包、版本或安装状态已变化，请重新浏览插件商店。");
type Listing = Awaited<ReturnType<OfficialPlugins["list"]>>["plugins"][number];

/** This adapter has no access to the approval UI or its settings. It uses the same
 * reviewed releases, dependency solver and disk transaction as the console. */
export class MarketplacePackages {
  private runtime: Runtime;
  private signal: AbortSignal;
  private invalidate: () => void;
  private updates: PluginUpdates;

  constructor(runtime: Runtime, signal: AbortSignal, invalidate: () => void) {
    this.runtime = runtime;
    this.signal = signal;
    this.invalidate = invalidate;
    this.updates = this.updateChecker();
  }

  private updateChecker() {
    return new PluginUpdates(this.signal, async (reviews, ids, registry) => {
      const entries = registry ? officialUpdateEntries(registry, undefined, this.signal)
        : await this.dependencies(reviews, ids);
      return new CommunityPackages(this.runtime, reviews, entries).compatibleUpdateVersions(ids);
    });
  }

  private async dependencies(reviews: ReviewedCommunityEntry[], ids: ReadonlySet<string>) {
    const byId = new Map(reviews.map(p => [p.id, p]));
    const pending = new Set(ids);
    for (const id of pending) {
      const entry = byId.get(id);
      if (!entry) return readOfficialUpdateEntries(this.signal);
      for (const dep of entry.dependencies) pending.add(dep);
    }
    return [];
  }

  async list(checkUpdates: boolean): Promise<{ items: MarketplaceItem[]; incomplete: boolean }> {
    this.signal.throwIfAborted();
    let incomplete = false;
    const [entries, reviews] = await Promise.all([
      readOfficialUpdateEntries(this.signal).catch(() => undefined),
      readPublishedCommunityReviews(this.signal, undefined, () => { incomplete = true; }).catch(() => undefined),
    ]);
    this.signal.throwIfAborted();
    // An offline directory can still describe plugins. It never offers a withdrawn
    // package for installation just because it shipped with this host.
    const official = entries ? OfficialPlugins.forUpdate(this.runtime, entries, reviews ?? []) : new OfficialPlugins(this.runtime);
    const community = new CommunityPackages(this.runtime, reviews ?? localReviews, entries ?? []);
    const officialList = await official.list();
    const communityList = await community.list();
    if (checkUpdates) {
      let manager: OfficialPlugins | undefined;
      const reviewed = (registry: Record<string, any>, children: ReviewedCommunityEntry[]) =>
        manager ??= OfficialPlugins.forUpdate(this.runtime, officialUpdateEntries(registry, undefined, this.signal), children);
      await this.updates.list(this.runtime.list(),
        (registry, children) => registry ? reviewed(registry, children).list() : official.list(),
        (registry, ids, children) => reviewed(registry, children).compatibleUpdateVersions(ids));
    }
    const notices = this.updates.snapshot(this.runtime.list());
    const items: MarketplaceItem[] = [];
    const add = (source: MarketplaceItem["source"], row: Pick<Listing, "runtimeId" | "name" | "description" |
        "version" | "installedVersion" | "repository"> & { action: string | null }, current: boolean) => {
      const notice = current && notices.updates.find(n => n.runtimeId === row.runtimeId && n.source === source &&
        n.repository === row.repository && n.installedVersion === row.installedVersion);
      const version = notice ? notice.latestVersion : row.installedVersion ?? row.version;
      if (!version) return;
      items.push({ id: row.runtimeId, source, version, installedVersion: row.installedVersion,
        name: row.name.slice(0, 100), description: (row.description ?? "").slice(0, 400),
        action: notice ? "update" : current && row.action === "install" ? "install" : null });
    };
    for (const row of officialList.plugins) add("official", row, !!entries);
    for (const row of communityList.plugins) add("community", row, !!reviews);
    this.signal.throwIfAborted();
    return { items, incomplete: incomplete || !entries || !reviews || !!officialList.incomplete || !!notices.incomplete };
  }

  private async prepare({ id, source, action, version }: MarketplaceRequest) {
    this.signal.throwIfAborted();
    if (!["official", "community"].includes(source) || !["install", "update"].includes(action)) throw stale();
    const updating = action === "update";
    const notice = updating ? this.updates.snapshot(this.runtime.list()).updates.find(n =>
      n.runtimeId === id && n.source === source && n.latestVersion === version) : undefined;
    if (updating && !notice) throw Error("请先检查插件更新并选择已审核的新版。");
    const isOfficial = source === "official";
    const hasChildren = updating && [...this.runtime.records.keys()].some(key => key.startsWith(id + "/"));
    const reviews = !isOfficial || hasChildren ? await readPublishedCommunityReviews(this.signal) : [];
    const entries = isOfficial ? await readOfficialUpdateEntries(this.signal)
      : await this.dependencies(reviews, new Set([id]));
    const owner = isOfficial ? entries.find(entry => runtimeId(entry) === id) : reviews.find(entry => entry.id === id);
    if (!owner || (notice && notice.repository !== owner.repository)) throw stale();
    const packages = isOfficial ? OfficialPlugins.forUpdate(this.runtime, entries, reviews)
      : new CommunityPackages(this.runtime, reviews, entries);
    const plan = updating ? await packages.updatePlan(owner.id, version)
      : (await packages.list()).plugins.find(p => p.runtimeId === id);
    if (!plan || plan.action !== action || plan.version !== version || !plan.planKey ||
        plan.runtimeId !== id || (notice && plan.installedVersion !== notice.installedVersion)) throw stale();
    const steps: MarketPlan["steps"] = [];
    let manualOnly = !!(plan.components.length || plan.bundledPlugins.length || hasChildren);
    for (const step of plan.steps) {
      if (step.action === "uninstall") throw stale();
      // Official plans use short IDs, community plans use fully qualified runtime IDs.
      const entry = entries.find(p => (isOfficial ? p.id : runtimeId(p)) === step.id);
      const part = entry ?? reviews.find(p => p.id === step.id);
      if (!part) throw stale();
      const path = entry ? runtimeId(entry) : step.id;
      steps.push({ id: path, name: step.name.slice(0, 100), version: step.version, action: step.action });
      if (step.action !== "reuse" && part.verifiedReleases?.some(r =>
          r.version === step.version && r.bundledPluginIds?.length)) manualOnly = true;
    }
    if (!steps.some(step => step.action === action && step.id === id && step.version === version)) throw stale();
    this.signal.throwIfAborted();
    const key = createHash("sha256").update(JSON.stringify([id, source, version, action, owner.repository,
      plan.planKey, steps, manualOnly])).digest("hex");
    const preview: MarketPlan = { key, name: owner.name.slice(0, 100), steps, ...(manualOnly && { manualOnly }) };
    const execute = (guard?: () => void) => {
      const target = { id: owner.id, version, planKey: plan.planKey };
      return packages instanceof CommunityPackages && updating ? packages.applyUpdate(target, guard)
        : packages.apply({ ...target, action }, guard);
    };
    return { preview, execute };
  }

  async plan(input: MarketplaceRequest): Promise<MarketPlan> {
    return (await this.prepare(input)).preview;
  }

  async apply(input: MarketplaceRequest, key: string, guard?: () => void): Promise<{ message: string }> {
    const { preview, execute } = await this.prepare(input);
    if (preview.key !== key) throw stale();
    if (preview.manualOnly) throw Error("该计划包含额外组件或子插件，请在商店手动确认。");
    const check = () => { this.signal.throwIfAborted(); guard?.(); };
    check();
    try {
      const result = await execute(check);
      this.updates = this.updateChecker();
      return { message: result.message };
    } finally {
      this.invalidate();
    }
  }
}
