/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { Context as Cordis } from "@cordisjs/core";
import { readFileSync } from "node:fs";
import { readdir, readFile, mkdir, stat } from "node:fs/promises";
import { join, basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { atomic } from "./memory.ts";
import type { Logger } from "./logger.ts";
import { PluginState, validPluginId } from "./plugin-state.ts";
import { PackageProgress } from "./package-progress.ts";
import { PluginEvents } from "./plugin-events.ts";
import { PluginProcess, pluginRuntimeOptions, type PluginRuntimeOptions } from "./plugin-process.ts";
import { PluginHibernation, PluginWakeQueue, normalizeHibernation, hibernationFromRuntime, effectiveIdleMinutes, pluginHibernationDeclaration, type HibernationSettings } from "./plugin-hibernation.ts";
import { assertPluginCompatibility, PLUGIN_API_VERSION } from "./plugin-compatibility.ts";
import { OptionalServices } from "./optional-services.ts";
import { PersonaTransferRegistry } from "./persona-transfer.ts";
import { normalizeModelPreset } from "./model-config.ts";
import type { MarketplaceAPI, ModelPreset, ModelPresetsAPI } from "./plugin-api.ts";

type MarketplaceHost = { plugin(id: string, signal: AbortSignal): MarketplaceAPI };

export class Runtime {
  readonly personaTransfers = new PersonaTransferRegistry();
  bus = new Cordis();
  records = new Map<string, any>();
  services = new Map<string, any>();
  root: string;
  logger: Logger;
  pluginState: PluginState;
  readonly packageRecoveryBlocks = new Map<string, string>();
  events: PluginEvents;
  private actions: Promise<unknown> = Promise.resolve();
  private closing = false;
  private managementLifetime = new AbortController();
  get packageSignal() { return this.managementLifetime.signal; }
  private packageCommit?: Promise<void>;
  readonly packageProgress = new PackageProgress();
  private packageReaders = new Set<Promise<unknown>>();
  private changingPlugins?: Promise<void>;
  get pendingPackageCommit() { return this.packageCommit; }
  private processOptions: ReturnType<typeof pluginRuntimeOptions>;
  private hibernation: HibernationSettings;
  private readonly wakeQueue = new PluginWakeQueue();
  private idleTimer?: NodeJS.Timeout;
  private optionalServices: OptionalServices;
  private marketplace?: MarketplaceHost;
  // Keep the host out of the named service registry: plugins may already provide
  // their own "marketplace" service, and must never receive the approval API.
  setMarketplace(host: MarketplaceHost) {
    if (this.marketplace) throw Error("插件商店已接入");
    this.marketplace = host;
  }
  beginClose() {
    this.closing = true;
    clearInterval(this.idleTimer);
    for (const record of this.records.values()) record.controller?.abort(Error("核心正在关闭"));
  }
  constructor(root: string, logger: Logger, options: PluginRuntimeOptions = {}) {
    this.root = root;
    this.logger = logger;
    this.processOptions = pluginRuntimeOptions(options);
    this.hibernation = hibernationFromRuntime(options);
    this.optionalServices = new OptionalServices((record, name) => {
      let at = record;
      while (at && !at.local?.has(name)) at = at.parent;
      at ??= this.records.get(this.services.get(name)?.owner);
      if (!at || at.manifest.builtin || at.status !== "active" || at.controller?.signal.aborted) return;
      const value = at.local.get(name);
      return value === undefined ? undefined : { owner: at, value };
    }, this.processOptions.callTimeoutMs, this.processOptions.stopTimeoutMs);
    this.pluginState = new PluginState(root);
    this.events = new PluginEvents(logger);
    this.bus.on("internal/error", (...args: any[]) =>
      logger.error("cordis 错误", args.map(String)),
    );
    const stop = this.bus.stop.bind(this.bus);
    this.bus.stop = async () => {
      this.beginClose();
      await stop();
      await Promise.allSettled([...this.records.values()].map((record) => record.execution?.close()));
    };
    this.scheduleIdle();
  }
  private scheduleIdle() {
    clearInterval(this.idleTimer);
    if (!this.closing && this.hibernation.enabled)
      this.idleTimer = setInterval(() => void this.collectIdle(), 15_000).unref();
  }
  hibernationSnapshot() {
    return [...this.records.values()].filter(r => !r.manifest.builtin).map(record => {
      const active = record.status === "active" && !record.controller?.signal.aborted;
      const sleep: PluginHibernation | undefined = record.hibernator;
      const reason = !active ? "插件未运行" : !sleep ? "插件未声明支持休眠" : sleep.reason;
      const id = record.id as string;
      const pluginIdleMinutes = Number.isSafeInteger(record.hibernationIdleMinutes) ? record.hibernationIdleMinutes as number : null;
      return { id, state: active ? (sleep?.state ?? "running") : "inactive",
        eligible: !reason, reason, rssBytes: active ? (record.execution?.rssBytes ?? null) as number | null : null,
        idleMinutes: effectiveIdleMinutes(this.hibernation, id, pluginIdleMinutes ?? undefined),
        idleMode: this.hibernation.idleMinutesByPlugin[id]?.mode ?? "global",
        pluginIdleMinutes };
    });
  }
  async setHibernation(settings: HibernationSettings) {
    this.hibernation = normalizeHibernation(settings);
    this.scheduleIdle();
    // Waking one broken extension must not block the rest or undo a saved choice.
    await Promise.allSettled([...this.records.values()].map(record => {
      if (record.status === "active" && (!settings.enabled || settings.alwaysOn.includes(record.id)))
        return record.hibernator?.resume();
    }));
  }
  async collectIdle(now = Date.now()) {
    const settings = this.hibernation;
    if (!settings.enabled || this.closing || this.packageCommit) return;
    await Promise.all([...this.records.values()].map(async record => {
      if (!record.hibernator || record.status !== "active" || settings.alwaysOn.includes(record.id)) return;
      try {
        const idleMinutes = effectiveIdleMinutes(settings, record.id as string, record.hibernationIdleMinutes);
        await record.hibernator.collect(now, () => settings === this.hibernation && !this.packageCommit &&
          !this.closing && record.status === "active", idleMinutes * 60_000);
      } catch (error) {
        if (!record.controller.signal.aborted) this.logger.warn("插件休眠检查失败", { id: record.id, error });
      }
    }));
  }
  get globalCallTimeoutMs() { return this.processOptions.callTimeoutMs; }
  /** 单插件的调用时长覆盖（毫秒）：只影响之后 reload 起来的插件进程，已运行的不变。 */
  setPluginCallTimeouts(callTimeouts: Record<string, number>) {
    this.processOptions = pluginRuntimeOptions({ ...this.processOptions, callTimeouts: { ...callTimeouts } });
  }
  /** 各插件进程当前实际使用的调用时长（毫秒）：只在活动中的扩展插件上存在。 */
  activeCallTimeouts(): Record<string, number> {
    const result: Record<string, number> = {};
    for (const record of this.records.values())
      if (!record.manifest.builtin && record.status === "active" && typeof record.callTimeoutMs === "number")
        result[record.id] = record.callTimeoutMs;
    return result;
  }
  list() {
    return [...this.records.values()].map(
      ({ id, manifest, status, error }) => ({ ...manifest, id, status, error,
        enabled: manifest.builtin || this.pluginState.enabled(id), apiVersion: manifest.apiVersion ?? "1.x" }),
    );
  }
  listModelPresets(): (ModelPreset & { owner: string })[] {
    const result: (ModelPreset & { owner: string })[] = [];
    for (const record of this.records.values()) {
      if (record.status !== "active" || record.controller?.signal.aborted || !record.modelPresets) continue;
      for (const preset of record.modelPresets.values())
        result.push({ ...preset, types: [...preset.types], owner: record.id });
    }
    return result;
  }
  async builtin(id: string, value: any, setup?: (ctx: any) => any) {
    return this.load(
      id,
      {
        id,
        name: id,
        description: "核心服务",
        version: "0.1.0",
        builtin: true,
      },
      async (ctx: any) => {
        ctx.provide(id, value);
        await setup?.(ctx);
      },
    );
  }
  async scan() {
    return this.serial(async () => {
      const root = join(this.root, "plugins");
      await mkdir(root, { recursive: true });
      for (const dir of await readdir(root, { withFileTypes: true })) {
        if (dir.isDirectory()) await this.scanDirectory(dir.name, join(root, dir.name));
      }
      await this.resumeBlocked();
    });
  }
  private serial<T>(task: () => Promise<T>, preparing = false): Promise<T> {
    const result = this.actions.then(async () => {
      // Package acquisition is still exclusive with all other writes. Only its
      // file/record switch needs to exclude readers. Other mutations do so immediately.
      if (preparing) {
        try { return await task(); }
        finally { this.packageProgress.clear(); }
      }
      let release!: () => void;
      this.changingPlugins = new Promise<void>(resolve => { release = resolve; });
      try {
        await this.drainPackageReaders();
        return await task();
      } finally {
        this.changingPlugins = undefined;
        release();
      }
    });
    this.actions = result.catch(() => {});
    return result;
  }
  private async scanDirectory(id: string, dir: string) {
    try {
      // Uninstall keeps the data directory. Only a directory with a program is a plugin.
      const entries = await readdir(dir);
      if (entries.includes("plugin.yaml") || entries.includes("index.ts")) await this.loadPath(id);
    } catch (error) {
      // Shutdown and a package transaction must still see failures and stop or roll back.
      if (this.closing || this.packageCommit) throw error;
      this.logger.error("插件目录加载失败，已跳过", { id, error });
    }
  }
  // Inspect only the files of previously active plugins. Importing even a module's
  // top level could perform an irreversible external action during a reversible trial.
  async checkInstalledPlugins(ids: string[]) {
    await this.pluginState.load();
    for (const id of ids) {
      try {
        if (!validPluginId(id) || !this.pluginState.enabled(id)) throw Error("无效或已停用");
        const dir = join(this.root, "plugins", id.split("/").join("/sub/"));
        this.validateManifest(parse(await readFile(join(dir, "plugin.yaml"), "utf8")), dir, id);
        if (!(await stat(join(dir, "index.ts"))).isFile()) throw Error("缺少插件入口文件");
      } catch (error: any) { throw Error(`插件 ${id} 预检失败：${error.message}`); }
    }
  }
  private validateManifest(manifest: any, dir: string, id: string) {
    for (const key of ["id", "name", "description", "version"])
      if (typeof manifest?.[key] !== "string") throw Error("manifest 缺少 " + key);
    if (manifest.id !== basename(dir)) throw Error("manifest ID 必须匹配目录");
    manifest.builtin = false;
    for (const [target, reason] of this.packageRecoveryBlocks)
      if (target === id || id.startsWith(target + "/")) throw Error(reason);
    assertPluginCompatibility(manifest);
    if (manifest.console?.groupChildren !== undefined && typeof manifest.console.groupChildren !== "boolean")
      throw Error("console.groupChildren 必须是布尔值");
    pluginHibernationDeclaration(manifest.hibernation);
    if (manifest.depends !== undefined && (!Array.isArray(manifest.depends) || manifest.depends.some((name: any) => typeof name !== "string")))
      throw Error("插件依赖必须是服务名称数组");
    if (manifest.optionalDepends !== undefined && (!Array.isArray(manifest.optionalDepends) || manifest.optionalDepends.some((name: any) =>
      typeof name !== "string" || !name.trim() || name.length > 200 || manifest.depends?.includes(name))))
      throw Error("optionalDepends 必须是非空服务名称数组，不能重复声明必需依赖");
  }
  async managePackages<T>(task: () => Promise<T>, mode: "read" | "prepare" | "write" = "write"): Promise<T> {
    this.packageSignal.throwIfAborted();
    if (mode === "read") {
      while (this.packageCommit || this.changingPlugins) await (this.packageCommit ?? this.changingPlugins);
      this.packageSignal.throwIfAborted();
      if (this.closing) throw Error("核心正在关闭");
      const result = Promise.resolve().then(task);
      this.packageReaders.add(result);
      try { return await result; }
      finally { this.packageReaders.delete(result); }
    }
    return this.serial(async () => {
      if (this.closing) throw Error("核心正在关闭");
      return task();
    }, mode === "prepare");
  }
  async drainPackageReaders() {
    await Promise.allSettled(this.packageReaders);
  }
  async finishManagement() {
    this.managementLifetime.abort(Error("核心正在关闭"));
    await this.actions;
    await this.drainPackageReaders();
  }
  // managePackages serializes callers. Protect the entire multi-plugin commit, including its rollback.
  beginPackageCommit() {
    let finish!: () => void;
    this.packageCommit = new Promise<void>(resolve => { finish = resolve; });
    return () => { this.packageCommit = undefined; finish(); };
  }
  private lookup(record: any, name: string) {
    let at = record;
    while (at) {
      if (at.local?.has(name)) return at.local.get(name);
      at = at.parent;
    }
    return this.services.get(name)?.value;
  }
  private async children(record: any) {
    let dirs;
    try { dirs = await readdir(join(record.dir, "sub"), { withFileTypes: true }); }
    catch (error: any) { if (error.code === "ENOENT") return; throw error; }
    for (const child of dirs) {
      if (!child.isDirectory() || (Array.isArray(record.manifest.sub) && !record.manifest.sub.includes(child.name))) continue;
      const id = record.id + "/" + child.name;
      if (this.records.get(id)?.parent !== record) await this.scanDirectory(id, join(record.dir, "sub", child.name));
    }
  }
  async resumeBlocked() {
    let progress = true;
    while (progress) {
      progress = false;
      for (const record of [...this.records.values()]) {
        if (record.status !== "blocked" || !record.dir || !this.pluginState.enabled(record.id)) continue;
        const parent = record.parent ? this.records.get(record.parent.id) : undefined;
        if (parent && parent.status !== "active") continue;
        const dependencies = new Set([...(record.manifest.depends ?? []),
          ...[...(record.dependencies ?? [])].filter((name) => !record.provided?.has(name)), ...(record.missingDependencies ?? [])]);
        if ([...dependencies].some((name) => this.lookup({ parent }, name as string) === undefined)) continue;
        const loaded = await this.loadPath(record.id);
        if (loaded.status === "active") progress = true;
      }
    }
  }
  async loadPath(id: string) {
    if (this.closing) throw Error("核心正在关闭");
    if (!validPluginId(id)) throw Error("插件 ID 无效");
    if (this.records.get(id)?.status === "active") return this.records.get(id);
    const parts = id.split("/");
    const parent =
      parts.length > 1
        ? this.records.get(parts.slice(0, -1).join("/"))
        : undefined;
    const dir = join(this.root, "plugins", parts.join("/sub/"));
    let manifest: any;
    try {
      await this.pluginState.load();
      manifest = parse(await readFile(join(dir, "plugin.yaml"), "utf8"));
      this.validateManifest(manifest, dir, id);
      const enabled = this.pluginState.enabled(id);
      const missing = (manifest.depends ?? []).filter((name: string) => this.lookup({ parent }, name) === undefined);
      const blocked = parts.length > 1 && (parent?.controller?.signal.aborted || !["active", "loading"].includes(parent?.status))
        ? "父插件未启用：" + parts.slice(0, -1).join("/")
        : missing.length ? "等待依赖：" + missing.join("、") : undefined;
      if (!enabled || blocked) {
        const record = { id, manifest, dir, parent, status: enabled ? "blocked" : "stopped",
          error: enabled ? blocked : undefined, dependencies: new Set(manifest.depends ?? []), local: new Map() };
        this.records.set(id, record);
        await this.children(record);
        return record;
      }
      if (parent?.hibernator) {
        // A separately installed child may arrive after the parent's first scan.
        await parent.hibernator.resume();
        if (this.records.get(parent.id) !== parent || parent.controller.signal.aborted)
          throw Error("父插件已停用");
        parent.hibernator.pin("需要管理子插件");
      }
      return await this.load(id, manifest, undefined, parent, dir, true);
    } catch (error: any) {
      this.logger.error("插件加载失败", { id, error });
      this.records.set(id, {
        id,
        manifest: manifest && typeof manifest === "object" ? { ...manifest, builtin: false } : { name: id },
        status: "failed",
        error: error?.message ?? String(error),
        dir,
        parent,
      });
      return this.records.get(id);
    }
  }
  async load(
    id: string,
    manifest: any,
    apply: any,
    parent?: any,
    dir?: string,
    isolated = false,
  ) {
    if (this.closing) throw Error("核心正在关闭");
    if (this.records.get(id)?.status === "active") return this.records.get(id);
    const { callTimeouts, ...options } = this.processOptions;
    const callTimeoutMs = Object.hasOwn(callTimeouts, id) ? callTimeouts[id] : options.callTimeoutMs;
    const record: any = {
      id,
      callTimeoutMs,
      manifest,
      parent,
      dir,
      status: "loading",
      local: new Map(),
      dependencies: new Set(),
      missingDependencies: new Set(),
      provided: new Set(),
      pending: [],
    };
    this.records.set(id, record);
    const lookup = (name: string) => {
      let at = record;
      while (at) {
        if (at.local.has(name)) return at.local.get(name);
        at = at.parent;
      }
      return this.services.get(name)?.value;
    };
    const fail = (error: any) => {
      record.status = record.missingDependencies.size ? "blocked" : "failed";
      record.error = error?.message ?? String(error);
      this.logger.error("插件失败", { id, error });
    };
    let finish!: () => void;
    const complete = new Promise<void>((r) => (finish = r));
    record.fork = (parent?.cordis ?? this.bus).plugin(async (native: any) => {
      record.cordis = native;
      const controller = new AbortController();
      record.controller = controller;
      controller.signal.addEventListener("abort", () => this.optionalServices.refresh(), { once: true });
      const alive = () => controller.signal.throwIfAborted();
      const log = Object.freeze(Object.fromEntries(["log", "debug", "info", "warn", "error"].map((name) => [name, (...args: any[]) => (this.logger as any)[name](...args)])));
      native.effect(() => () => controller.abort(Error("插件已停用")));
      let pluginMemory: any;
      let pluginChannels: any;
      const facades = new Map<string, any>();
      const pin = (reason: string) => record.hibernator?.pin(reason);
      const get = (name: string, strict = true) => {
        alive();
        if (!["web", "tools", "logger"].includes(name)) pin("使用其他服务或依赖");
        const value = lookup(name);
        if (value === undefined && strict) {
          record.missingDependencies.add(name);
          throw Error("依赖缺失：" + name);
        }
        if (value !== undefined) record.dependencies.add(name);
        if (name === "logger" && !manifest.builtin) return log;
        if (name === "approval" && !manifest.builtin) {
          if (!facades.has(name) && value) facades.set(name, Object.freeze({ request: (...args: any[]) => { alive(); return value.request(...args); } }));
          return facades.get(name);
        }
        if (name === "channels" && value?.plugin) {
          pluginChannels ??= value.plugin(id, (dispose: any) =>
            native.effect(() => dispose),
          );
          return pluginChannels;
        }
        if (name === "memory" && !manifest.builtin && value?.engine) {
          pluginMemory ??= value.engine.plugin(id, (dispose: any) =>
            native.effect(() => dispose),
          );
          return pluginMemory;
        }
        if (name === "facts" && !manifest.builtin)
          throw Error("事实管理服务仅供核心使用；插件使用memory接口");
        if (name === "chat" && !manifest.builtin)
          throw Error("请使用 ctx.sessions 调用带人格和记忆的会话");
        if (!manifest.builtin && ["web", "tools", "llm", "models", "personas", "sessions"].includes(name) && value) {
          if (facades.has(name)) return facades.get(name);
          let facade: any;
          const sleep: PluginHibernation | undefined = record.hibernator;
          if (name === "web") facade = {
            page: (path: string, handler: any, entry?: any) => {
              alive();
              const install = (run: any) => {
                const dispose = value.registerPlugin(id, controller.signal, "GET", path, run, entry);
                return native.effect(() => dispose);
              };
              return sleep ? sleep.page(path, handler, entry, install) : install(handler);
            },
            api: (path: string, handler: any) => { alive(); pin("注册了写入接口"); const dispose = value.registerPlugin(id, controller.signal, "POST", path, handler); return native.effect(() => dispose); },
          };
          const register = (mode: string) => (tool: any) => {
            alive();
            const install = (input: any) => {
              const dispose = value[mode]({ ...input, owner: id, hostBuiltin: false }, controller.signal);
              return native.effect(() => dispose);
            };
            return sleep ? sleep.tool(mode, tool, install) : install(tool);
          };
          if (name === "tools") facade = {
            register: register("register"),
            registerTransient: register("registerTransient"),
            registerMultimodal: register("registerMultimodal"),
            list: () => { alive(); return structuredClone(value.list()); },
            call: (name: string, args: any, session: any, ...rest: any[]) => { alive(); sleep?.startupAction(); return value.call(name, args, { ...session, signal: AbortSignal.any([controller.signal, ...(session?.signal ? [session.signal] : [])]) }, ...rest); },
          };
          if (name === "llm") facade = { chat: (options: any) => {
            alive();
            const run = () => value.chat({ ...options, signal: AbortSignal.any([controller.signal, ...(options.signal ? [options.signal] : [])]) });
            return value.diagnostics?.enabled ? value.diagnostics.run({ plugin_id: id, purpose: "plugin_chat" }, run) : run();
          } };
          if (name === "models" || name === "personas") facade = { list: (...args: any[]) => { alive(); return value.list(...args); },
            ...(name === "models" ? { connection: (selected: string) => { alive(); return value.connection(selected); } } : {
              registerTransfer: (adapter: any) => {
                alive();
                const dispose = this.personaTransfers.register(id, manifest.name, controller.signal, adapter,
                  () => record.status === "active" && this.records.get(id) === record);
                return native.effect(() => dispose);
              },
            }) };
          if (name === "sessions") facade = value.plugin(id, controller.signal, callTimeoutMs);
          Object.freeze(facade); facades.set(name, facade); return facade;
        }
        return value;
      };
      const config: any = (file = manifest.config ?? "config.json") => {
        alive();
        const target = configPath(file);
        try {
          return JSON.parse(requireRead(target));
        } catch (error: any) {
          if (error.code !== "ENOENT")
            this.logger.warn("插件配置损坏，使用默认值", { id, error });
          return {};
        }
      };
      const configPath = (file: string) => {
        const base = join(dir ?? join(this.root, "config"), "data");
        const target = resolve(base, file);
        if (!target.startsWith(base + "\\") && !target.startsWith(base + "/"))
          throw Error("配置路径越界");
        return target;
      };
      const requireRead = (file: string) => {
        try {
          return readFileSync(file, "utf8");
        } catch (error: any) {
          if (error.code !== "ENOENT")
            this.logger.warn("插件配置读取失败，使用默认值", { id, error });
          throw error;
        }
      };
      config.read = async (file = manifest.config ?? "config.json") => {
        alive();
        try {
          return JSON.parse(await readFile(configPath(file), "utf8"));
        } catch (error: any) {
          if (error.code !== "ENOENT")
            this.logger.warn("插件配置损坏，使用默认值", { id, error });
          return {};
        }
      };
      config.save = async (file: string, value: any) => {
        alive();
        record.hibernator?.startupAction();
        const target = configPath(file);
        await mkdir(join(target, ".."), { recursive: true });
        await atomic(target, JSON.stringify(value, null, 2));
      };
      // Each instance owns its entries, even across reloads of the same plugin ID.
      const modelPresets: ModelPresetsAPI = {
        register(input) {
          alive();
          pin("注册了模型预设");
          const preset = normalizeModelPreset(input);
          if (!record.modelPresets) {
            record.modelPresets = new Map<string, ModelPreset>();
            controller.signal.addEventListener("abort", () => record.modelPresets.clear(), { once: true });
          }
          const entries: Map<string, ModelPreset> = record.modelPresets;
          if (entries.has(preset.id)) throw Error("本插件已注册同名模型预设 ID");
          if (entries.size >= 32) throw Error("每个插件最多同时注册 32 个模型预设");
          entries.set(preset.id, preset);
          return () => { if (entries.get(preset.id) === preset) entries.delete(preset.id); };
        },
      };
      const ctx: any = {
        get,
        modelPresets: Object.freeze(modelPresets),
        optional: (name: string, listener: any) => {
          alive();
          pin("使用可选服务");
          return native.effect(() => this.optionalServices.watch(record, name, listener, (error) => {
            if (controller.signal.aborted || this.records.get(id) !== record) return;
            fail(error);
            void this.stop(id, true).catch((cleanup) => this.logger.error("可选服务消费者清理失败", { id, error: cleanup }));
          }));
        },
        logger: manifest.builtin ? this.logger : log,
        apiVersion: PLUGIN_API_VERSION,
        signal: controller.signal,
        config,
        provide: (name: string, value: any) => {
          alive();
          pin("提供服务");
          if (record.local.has(name) || (!parent && this.services.has(name)))
            throw Error("服务重名：" + name);
          record.local.set(name, value);
          record.provided.add(name);
          if (!parent) this.services.set(name, { value, owner: id });
          native.effect(() => () => {
            record.local.delete(name);
            if (!parent && this.services.get(name)?.owner === id)
              this.services.delete(name);
            this.optionalServices.refresh();
          });
          this.optionalServices.refresh();
        },
        effect: (fn: any) => { alive(); return native.effect(fn); },
        on: (event: string, fn: any) => {
          alive();
          pin("需要持续接收事件");
          const dispose = this.events.on(event, async (...args: any[]) => {
            if (controller.signal.aborted) return;
            try {
              await fn(...args);
            } catch (error) {
              if (controller.signal.aborted || this.records.get(id) !== record) return;
              fail(error);
              await this.stop(id, true);
            }
          });
          return native.effect(() => dispose);
        },
        emit: (event: string, payload: any) => { alive();
          record.hibernator?.startupAction();
          if (!event.startsWith(`plugin:${id}:`) || event.length > 200) throw Error("插件只能发布 plugin:<自身ID>:<事件>，不能伪造核心事件");
          this.events.emit(event, payload);
        },
        plugin: (module: any) => {
          alive();
          pin("需要管理子插件");
          const task = Promise.resolve(module).then(async (mod) => {
            let target = mod.id;
            if (!target && dir) {
              for (const child of await readdir(join(dir, "sub"), {
                withFileTypes: true,
              })) {
                if (!child.isDirectory()) continue;
                const candidate = await import(
                  pathToFileURL(join(dir, "sub", child.name, "index.ts")).href
                );
                if (candidate.apply === mod.apply) {
                  target = child.name;
                  break;
                }
              }
            }
            if (!target) throw Error("无法确定子插件目录，请导出 id");
            const child = await this.loadPath(id + "/" + target);
            return { id: child.id, status: child.status, error: child.error };
          });
          record.pending.push(task);
          return task;
        },
      };
      const market = this.marketplace;
      if (market && !manifest.builtin) {
        let facade: MarketplaceAPI | undefined;
        const active = () => {
          alive();
          // Both listing and applying packages can enter the same management
          // queue that is currently awaiting this plugin's apply() callback.
          if (record.status !== "active" || this.records.get(id) !== record)
            throw Error("请等待插件启用后再使用插件商店");
        };
        Object.defineProperty(ctx, "marketplace", { get: () => {
          alive();
          pin("使用插件商店");
          if (facade) return facade;
          const scoped = market.plugin(id, controller.signal);
          facade = Object.freeze<MarketplaceAPI>({
            async list(input) { active(); return scoped.list(input); },
            async status(requestId) { active(); return scoped.status(requestId); },
            async request(input) { active(); return scoped.request(input); },
          });
          return facade;
        } });
      }
      for (const name of [
        "tools",
        "llm",
        "memory",
        "approval",
        "channels",
        "web",
        "models",
        "personas",
        "sessions",
      ])
        Object.defineProperty(ctx, name, {
          get: () => {
            const service = get(name);
            if (!manifest.builtin) return service;
            if (name === "web")
              return {
                ...service,
                page: (...args: any[]) => {
                  const dispose = service.page(...args);
                  return native.effect(() => dispose);
                },
                api: (...args: any[]) => {
                  const dispose = service.api(...args);
                  return native.effect(() => dispose);
                },
              };
            if (name !== "tools") return service;
            return {
              register: (tool: any) => {
                const dispose = service.register({ ...tool, owner: id, hostBuiltin: true });
                return native.effect(() => dispose);
              },
              registerTransient: (tool: any) => {
                const dispose = service.registerTransient({ ...tool, owner: id, hostBuiltin: true });
                return native.effect(() => dispose);
              },
              registerMultimodal: (tool: any) => {
                const dispose = service.registerMultimodal({ ...tool, owner: id, hostBuiltin: true });
                return native.effect(() => dispose);
              },
              list: () => service.list(),
              call: (...args: any[]) => service.call(...args),
            };
          },
        });
      try {
        // Revoke the whole instance tree synchronously. Process cleanup still runs
        // in order, and stopping a child first detaches it from this parent.
        const parentSignal: AbortSignal | undefined = parent?.controller?.signal;
        if (parentSignal?.aborted) throw Error("父插件已停用");
        parentSignal?.addEventListener("abort", () => controller.abort(Error("父插件已停用")), {
          once: true, signal: controller.signal,
        });
        let generation: AbortController | undefined;
        const hibernationDeclaration = pluginHibernationDeclaration(manifest.hibernation);
        if (isolated && hibernationDeclaration) {
          if (hibernationDeclaration.idleMinutes !== undefined) record.hibernationIdleMinutes = hibernationDeclaration.idleMinutes;
          const valid = () => !this.closing && !controller.signal.aborted && this.records.get(id) === record &&
            this.pluginState.enabled(id);
          record.hibernator = new PluginHibernation({
            valid,
            execution: () => record.execution,
            start: () => this.wakeQueue.run(controller.signal, async () => {
              if (!valid()) throw Error("插件已停用");
              const current = parse(await readFile(join(dir!, "plugin.yaml"), "utf8"));
              this.validateManifest(current, dir!, id);
              if (!isDeepStrictEqual(manifest, current)) throw Error("插件清单已变化，请重新加载插件");
              if (!valid()) throw Error("插件已停用");
              await startProcess();
            }),
            retire: async execution => {
              generation?.abort(Error("插件进入休眠"));
              await execution.close();
              if (record.execution === execution) record.execution = undefined;
            },
            fault: error => fault(error),
          });
          if (parent || manifest.sub !== undefined) pin("存在父子插件关系");
          if (manifest.optionalDepends?.length) pin("声明了可选服务");
        }
        const fault = (error: Error) => {
          if (this.records.get(id) !== record || controller.signal.aborted) return;
          fail(error);
          void this.stop(id, true).catch((cleanup) => this.logger.error("故障插件清理失败", { id, error: cleanup }));
        };
        const startProcess = async () => {
          alive();
          // The instance owns the host registrations. Only this worker's signal
          // expires on sleep, so the next worker receives a fresh one.
          let context = ctx;
          if (record.hibernator) {
            generation = new AbortController();
            context = Object.create(ctx, { signal: { value: AbortSignal.any([controller.signal, generation.signal]) } });
          }
          const execution = new PluginProcess(id, context, { ...options, callTimeoutMs }, error => {
            if (record.execution === execution) fault(error);
          });
          record.execution = execution;
          const startup = await execution.start(dir!);
          if (startup?.hasEffects) pin("持有需要清理的长期资源");
        };
        for (const name of manifest.depends ?? []) get(name);
        if (isolated) {
          native.effect(() => () => { void record.execution?.close(); });
          await startProcess();
          record.hibernator?.started();
        } else {
          if (typeof apply !== "function") throw Error("插件缺少 apply");
          await apply(ctx);
        }
        alive();
        record.status = "active";
        this.optionalServices.refresh();
        await Promise.all(record.pending);
        if (dir) await this.children(record);
        this.logger.info("插件加载", { id });
      } catch (error) {
        fail(error);
        controller.abort(error);
      } finally {
        finish();
      }
    });
    await complete;
    if (["failed", "blocked"].includes(record.status)) {
      for (const child of this.records.values())
        if (child.parent === record && child.status === "active")
          await this.stop(child.id, true);
      await record.fork.dispose();
      await record.execution?.close();
    }
    return record;
  }
  async stop(id: string, internal = false, reason?: string) {
    const record = this.records.get(id);
    if (!record) throw Error("插件不存在");
    if (record.manifest.builtin && !internal) throw Error("内置插件不可卸载");
    if (record.stopping) return record.stopping;
    record.stopping = (async () => {
    record.controller?.abort(Error("插件已停用"));
    for (const child of this.records.values())
      if (child.parent === record && child.status === "active")
        await this.stop(child.id, true, "父插件未启用：" + id);
    await record.fork?.dispose();
    await record.execution?.close();
    if (record.status !== "failed") { record.status = "stopped"; record.error = undefined; }
    if (reason && this.pluginState.enabled(id)) { record.status = "blocked"; record.error = reason; }
    this.logger.info("插件卸载", { id });
    for (const other of this.records.values())
      if (
        other.status === "active" &&
        [...other.dependencies].some((n: any) => {
          let at = other;
          while (at) {
            if (at.local.has(n)) return false;
            at = at.parent;
          }
          return !this.services.has(n);
        })
      )
        await this.stop(other.id, true, "等待依赖恢复");
    })();
    return record.stopping;
  }
  async action(id: string, action: string, options?: { onlyIfActive?: boolean }) {
    this.packageSignal.throwIfAborted();
    return this.serial(async () => {
      if (this.closing) throw Error("核心正在关闭");
      if (!validPluginId(id)) throw Error("插件 ID 无效");
      const record = this.records.get(id);
      if (!record) throw Error("插件不存在");
      if (record?.manifest.builtin) throw Error("内置插件不可管理");
      if (!["stop", "start", "reload"].includes(action)) throw Error("操作无效");
      await this.pluginState.load();
      // 排队时看到的活动状态可能已被先执行的停用操作改变。
      if (action === "reload" && options?.onlyIfActive &&
          (record.status !== "active" || !this.pluginState.enabled(id))) return;
      if (action === "stop") {
        await this.pluginState.setEnabled(id, false);
        return this.stop(id);
      }
      if (action === "start") {
        if (record.parent && this.records.get(record.parent.id)?.status !== "active")
          throw Error("请先启用父插件：" + record.parent.id);
        await this.pluginState.setEnabled(id, true);
      }
      if (action === "reload" && record) await this.stop(id);
      const loaded = await this.loadPath(id);
      await this.resumeBlocked();
      return loaded;
    });
  }
}
