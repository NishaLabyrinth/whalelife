/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomic } from "./memory.ts";
import { validPluginId } from "./plugin-state.ts";
import { inspectPluginRemoval } from "./plugin-removal-files.ts";
import type { Runtime } from "./runtime.ts";
import type { MarketplaceAPI, MarketplaceQuery, MarketplaceRequest, MarketplaceResult } from "./plugin-api.ts";
import type { MarketplacePackages, MarketPlan } from "./marketplace-packages.ts";

type Packages = Pick<MarketplacePackages, "list" | "plan" | "apply">;
type Catalog = Awaited<ReturnType<Packages["list"]>>;
type Grant = { plugin: string; version: string; identity: string; install: boolean; update: boolean };
type Settings = { format: 1; revision: string; grants: Grant[] };
type Ticket = MarketplaceRequest & {
  requestId: string; plugin: string; pluginVersion: string; owner: AbortSignal; plan: MarketPlan;
  status: MarketplaceResult["status"] | "running"; message: string; expiresAt: number;
};
const ttl = 15 * 60_000;
const conflict = (message: string) => Object.assign(Error(message), { status: 409 });
const fields = (value: any, keys: string[]) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).every(k => keys.includes(k));
const flags = (g: any) => validPluginId(g?.plugin) && typeof g.version === "string" &&
  typeof g.install === "boolean" && typeof g.update === "boolean";
const completed = (t: Ticket) => t.status !== "running" && t.status !== "pending";
const result = (t: Ticket): MarketplaceResult => ({
  requestId: t.requestId, status: t.status === "running" ? "pending" : t.status, message: t.message,
});
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Host-only. The plugin gets a scoped facade, never a plan key, approval method or registry URL. */
export class Marketplace {
  private runtime: Runtime;
  private packages: Packages;
  private file: string;
  private tickets = new Map<string, Ticket>();
  private previews = new Map<AbortSignal, Promise<MarketplaceResult>>();
  private settingsWrite?: Promise<void>;
  private changedRevision?: string;
  private cache?: { until: number; key: string; updates: boolean; read: Promise<Catalog> };
  private recent = new Set<string>();
  private instances = new WeakMap<AbortSignal, string>();
  private closing: () => boolean;

  constructor(runtime: Runtime, packages: Packages, closing: () => boolean) {
    this.runtime = runtime;
    this.packages = packages;
    this.file = join(runtime.root, "config", "marketplace.json");
    this.closing = closing;
  }

  private active(plugin: string, signal?: AbortSignal) {
    const record = this.runtime.records.get(plugin);
    if (this.closing() || this.runtime.packageSignal.aborted || !record || record.manifest.builtin ||
        record.status !== "active" || record.controller.signal.aborted ||
        (signal && record.controller.signal !== signal)) throw conflict("申请插件已停用或更换，请重新发起申请。");
    return record;
  }

  private async settings(): Promise<Settings> {
    let raw: string;
    try { raw = await readFile(this.file, "utf8"); }
    catch (error: any) {
      if (error.code === "ENOENT") return { format: 1, revision: "initial", grants: [] };
      throw error;
    }
    const data = JSON.parse(raw);
    if (data?.format !== 1 || typeof data.revision !== "string" || !Array.isArray(data.grants) ||
        !data.grants.every((g: any) => flags(g) && typeof g.identity === "string") ||
        new Set(data.grants.map((g: Grant) => g.plugin)).size !== data.grants.length)
      throw Error("插件商店权限配置无效，已停止自动执行。");
    return data;
  }

  // A replacement with the same ID must not inherit permission solely by reusing a name.
  private async identity(record: any) {
    if (!record.dir) return digest([record.id, record.manifest]);
    // Reuse the host's read-only program inventory, excluding private data and independent children.
    const directory = "plugins/" + record.id.replaceAll("/", "/sub/");
    const { fingerprint, manifest } = await inspectPluginRemoval(this.runtime.root, { directory, preserve: ["sub"] });
    if (manifest.version !== record.manifest.version) throw conflict("申请插件已更换，请重新加载。");
    return fingerprint;
  }

  private async permissions(settings: Settings, record: any) {
    const grant = settings.grants.find(g => g.plugin === record.id && g.version === record.manifest.version);
    if (grant && grant.identity === await this.identity(record)) return grant;
  }

  private revision(settings: Settings) {
    return digest([settings.revision, [...this.runtime.records.values()]
      .filter(r => !r.manifest.builtin && r.status === "active" && !r.controller.signal.aborted)
      .map(r => {
        const signal = r.controller.signal;
        if (!this.instances.has(signal)) this.instances.set(signal, randomUUID());
        return [r.id, r.manifest.version, this.instances.get(signal)];
      })]);
  }

  async configure(input: any, authorized: () => boolean) {
    if (!fields(input, ["plugin", "version", "install", "update", "revision"]) || !flags(input))
      throw Error("请选择申请插件并分别设置安装和更新权限。");
    if (this.settingsWrite) throw conflict("正在保存权限，请稍后重试。");
    const save = async () => {
      const record = this.active(input.plugin);
      const data = await this.settings();
      const identity = input.install || input.update ? await this.identity(record) : "";
      if (!authorized() || record !== this.active(input.plugin) || input.version !== record.manifest.version ||
          input.revision !== this.revision(data)) throw conflict("申请插件或权限已变化，请刷新后重新确认。");
      const grants = data.grants.filter(g => g.plugin !== input.plugin);
      const { plugin, version, install, update } = input;
      if (install || update) grants.push({ plugin, version, identity, install, update });
      const revision = randomUUID();
      await atomic(this.file, JSON.stringify({ format: 1, revision, grants }, null, 2));
      this.changedRevision = revision;
      this.runtime.logger.info("AI 商店权限已修改", { plugin, version, install, update });
    };
    this.settingsWrite = save();
    try { await this.settingsWrite; } finally { this.settingsWrite = undefined; }
  }

  private expire() {
    for (const t of this.tickets.values()) {
      if (t.status === "pending" && (t.expiresAt <= Date.now() || t.owner.aborted ||
          this.runtime.records.get(t.plugin)?.controller?.signal !== t.owner)) {
        t.status = "expired";
        t.message = "申请已过期或插件已停用，请重新查看商店。";
      }
      if (completed(t) && t.expiresAt + ttl < Date.now()) this.tickets.delete(t.requestId);
    }
  }

  async view() {
    const data = await this.settings();
    const revision = this.revision(data);
    const plugins = await Promise.all([...this.runtime.records.values()]
      .filter(r => !r.manifest.builtin && r.status === "active" && !r.controller.signal.aborted)
      .map(async r => {
        const grant = await this.permissions(data, r).catch(() => undefined);
        return { id: r.id, name: r.manifest.name, version: r.manifest.version,
          install: !!grant?.install, update: !!grant?.update };
      }));
    plugins.sort((a, b) => Number(this.recent.has(b.id)) - Number(this.recent.has(a.id)));
    this.expire();
    const requests = [...this.tickets.values()].reverse().map(({ owner, plan, ...t }) =>
      ({ ...t, name: plan.name, steps: structuredClone(plan.steps) }));
    return { revision, plugins, requests };
  }

  private async browse(input: MarketplaceQuery) {
    if (!fields(input, ["query", "offset", "limit", "checkUpdates"])) throw Error("商店查询参数无效");
    const { query = "", offset = 0, limit = 10, checkUpdates = false } = input;
    if (typeof query !== "string" || query.length > 100 || !Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 20 || typeof checkUpdates !== "boolean")
      throw Error("商店查询参数无效");
    const key = digest(this.runtime.list().filter(p => !p.builtin).map(p => [p.id, p.version, p.status]));
    let cache = this.cache;
    if (!cache || cache.until <= Date.now() || cache.key !== key || (checkUpdates && !cache.updates)) {
      cache = this.cache = { key, updates: checkUpdates, until: Date.now() + 60_000, read: this.packages.list(checkUpdates) };
    }
    const { items, incomplete } = await cache.read.catch(() => {
      if (this.cache === cache) this.cache = undefined;
      throw Error("暂时无法获取商店目录，请稍后查看。");
    });
    const term = query.trim().toLowerCase();
    const matches = items.filter(p => [p.id, p.name, p.description].some(v => v.toLowerCase().includes(term)));
    return { items: structuredClone(matches.slice(offset, offset + limit)), total: matches.length, incomplete };
  }

  plugin(plugin: string, owner: AbortSignal): MarketplaceAPI {
    return {
      list: async (input = {}) => {
        owner.throwIfAborted();
        this.recent.add(plugin);
        const response = await this.browse(input);
        owner.throwIfAborted();
        return response;
      },
      request: async input => {
        this.active(plugin, owner);
        if (!fields(input, ["id", "action", "source", "version"]) || !validPluginId(input.id) || input.id.length > 200 ||
            !["install", "update"].includes(input.action) || !["official", "community"].includes(input.source) ||
            typeof input.version !== "string" || !input.version || input.version.length > 100)
          throw Error("请按商店列出的插件、来源、版本和操作提交申请。");
        const { id, action, version, source } = input;
        if (this.previews.has(owner)) throw conflict("已有申请正在核对，请等待返回。");
        const task = this.prepare(plugin, owner, { id, action, version, source });
        this.previews.set(owner, task);
        try { return await task; } finally { this.previews.delete(owner); }
      },
      status: async requestId => {
        this.active(plugin, owner);
        this.expire();
        const t = this.tickets.get(requestId);
        if (!t || t.owner !== owner || t.plugin !== plugin) {
          if (typeof requestId !== "string" || !/^[0-9a-f-]{36}$/.test(requestId)) throw Error("申请号无效。");
          return { requestId, status: "expired", message: "该申请已失效或无法核对，请在控制台检查实际安装状态。" };
        }
        return result(t);
      },
    };
  }

  private async prepare(plugin: string, owner: AbortSignal, input: MarketplaceRequest) {
    this.expire();
    const previous = [...this.tickets.values()].filter(t => t.owner === owner);
    const same = previous.find(t => t.id === input.id && t.action === input.action && t.source === input.source &&
      t.version === input.version && t.expiresAt > Date.now());
    if (same) return result(same);
    if (previous.filter(t => !completed(t)).length >= 5) throw conflict("请先处理已有商店申请。");
    if (this.tickets.size >= 64) {
      const old = [...this.tickets.values()].find(completed);
      if (!old) throw conflict("商店申请已满，请先处理已有申请。");
      this.tickets.delete(old.requestId);
    }
    const record = this.active(plugin, owner);
    const settings = await this.settings();
    const grant = await this.permissions(settings, record);
    const plan = await this.packages.plan(input).catch(() => {
      throw Error("没有与申请匹配的可用发行包，请刷新商店或在控制台查看。");
    });
    this.active(plugin, owner);
    const changes = plan.steps.filter(s => s.action !== "reuse");
    if (!plan.key || plan.manualOnly || !changes.some(s => s.id === input.id && s.action === input.action && s.version === input.version) ||
        changes.some(s => !["install", "update", "enable"].includes(s.action) || s.id === plugin || plugin.startsWith(s.id + "/")))
      throw Error("该操作涉及申请插件自身或特殊安装步骤，请在商店手动处理。");
    const t: Ticket = { ...input, plugin, owner, pluginVersion: record.manifest.version, plan, requestId: randomUUID(),
      expiresAt: Date.now() + ttl, status: "pending", message: "等待用户在控制台「插件管理 → AI 商店权限」确认。" };
    this.tickets.set(t.requestId, t);
    const automatic = !!grant && changes.every(s => s.action === "install" ? grant.install : s.action === "update" && grant.update);
    this.runtime.logger.info("AI 商店申请", { plugin, ...input, automatic, requestId: t.requestId });
    if (automatic) {
      t.status = "running";
      t.message = "已获授权，正在核对和执行，请稍后查询结果。";
      // Do not hold a plugin RPC open while installing or restarting dependencies.
      setImmediate(() => void this.execute(t, settings.revision));
    }
    return result(t);
  }

  async decide(input: any, authorized: () => boolean) {
    if (!fields(input, ["requestId", "approve"]) || typeof input.approve !== "boolean" || !authorized())
      throw Error("请在主干控制台确认该申请。");
    this.expire();
    const t = this.tickets.get(input.requestId);
    if (!t || t.status !== "pending") throw conflict("申请已处理或失效，请刷新列表。");
    if (!input.approve) {
      t.status = "declined";
      t.message = "用户已拒绝本次申请。";
      this.runtime.logger.info("已拒绝 AI 商店申请", { plugin: t.plugin, requestId: t.requestId });
      return;
    }
    t.status = "running";
    t.message = "已确认，正在执行。";
    await this.execute(t, undefined, authorized);
  }

  private async execute(t: Ticket, automaticRevision?: string, authorized?: () => boolean) {
    const { id, version, action, source } = t;
    const input = { id, version, action, source };
    try {
      const guard = () => {
        this.active(t.plugin, t.owner);
        if (t.expiresAt <= Date.now() || (authorized && !authorized()) ||
            (automaticRevision && (this.settingsWrite || this.changedRevision && this.changedRevision !== automaticRevision)))
          throw conflict("授权已变化或过期。");
      };
      guard();
      if (automaticRevision) {
        const settings = await this.settings();
        if (settings.revision !== automaticRevision || !await this.permissions(settings, this.active(t.plugin, t.owner)))
          throw conflict("授权已变化。");
      }
      await this.packages.apply(input, t.plan.key, guard);
      t.status = "applied";
      t.message = action === "install" ? "已安装。" : "已更新。";
    } catch {
      t.status = "failed";
      t.message = "未能确认操作完成，授权或安装计划可能已变化。请在控制台核对，勿自动重试。";
    } finally {
      this.cache = undefined;
      this.runtime.logger.info("AI 商店申请处理结果", { plugin: t.plugin, ...input, requestId: t.requestId, status: t.status });
    }
  }
}
