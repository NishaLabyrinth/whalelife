/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { randomBytes } from "node:crypto";
import type { PersonaDraft, PersonaTransferAdapter, PersonaTransferFile } from "./plugin-api.ts";
import type { ModelConfig } from "./model-config.ts";
import type { PersonaFiles } from "./persona-config.ts";

const nonce = () => randomBytes(24).toString("hex");
const MAX_BYTES = 4 * 1024 * 1024;
const TTL = 120_000;
const unavailable = "插件已停用或重新加载，请重新选择";
const outdated = "配置或人格已变化，请重新读取并确认";
const invalid = "本次操作已失效，请重新开始";
export class TransferError extends Error {}
function check(ok: unknown, reason = "人格操作请求无效"): asserts ok {
  if (!ok) throw new TransferError(reason);
}
function exact(input: any, keys: string[]) {
  check(input && typeof input === "object" && !Array.isArray(input) &&
    Object.keys(input).every(k => keys.includes(k)) && keys.every(k => Object.hasOwn(input, k)));
}

type Registration = {
  id: string; name: string; instance: string; signal: AbortSignal;
  active: () => boolean; adapter: PersonaTransferAdapter;
};

/** The capability exposed to plugins is registration only. These entries stay in the host. */
export class PersonaTransferRegistry {
  private adapters = new Map<string, Registration>();

  register(id: string, name: string, signal: AbortSignal, adapter: PersonaTransferAdapter, active: () => boolean) {
    signal.throwIfAborted();
    check(!this.adapters.has(id), "本插件已注册人格导入导出");
    const { parse, serialize, onImported } = adapter ?? {};
    check((parse || serialize) && [parse, serialize, onImported].every(fn => fn === undefined || typeof fn === "function")
      && (!onImported || parse), "请提供有效的人格文件处理函数");
    const lifetime = new AbortController();
    const registration = { id, name: typeof name === "string" && name.trim() ? name : id,
      instance: nonce(), signal: lifetime.signal, active, adapter: { parse, serialize, onImported } };
    this.adapters.set(id, registration);
    const dispose = () => {
      signal.removeEventListener("abort", dispose);
      if (this.adapters.get(id) === registration) this.adapters.delete(id);
      lifetime.abort();
    };
    signal.addEventListener("abort", dispose, { once: true });
    return dispose;
  }

  list() {
    return [...this.adapters.values()].filter(item => item.active()).map(({ id, name, instance, adapter }) =>
      ({ id, name, instance, canImport: !!adapter.parse, canExport: !!adapter.serialize }));
  }
  lookup(id: string, instance: string) {
    const item = this.adapters.get(id);
    check(item && item.instance === instance && item.active() && !item.signal.aborted, unavailable);
    return item;
  }
}

type Action = "import" | "export";
type Receipt = { at: string; plugin: string; action: Action; persona: string; result: string };
type Request = {
  plugin: Registration; session: string; tab: string; configRevision: string; expires: number;
};
type Preview = Request & (
  | { stage: "edit" }
  | { stage: "import"; draft: PersonaDraft }
  | { stage: "export"; id: string; revision: string; fields: Partial<PersonaDraft> }
);
type Ticket = { key: string; value: Preview; clear: () => void };
type Services = {
  modelConfig: Pick<ModelConfig, "snapshot" | "importPersona">;
  personaFiles: Pick<PersonaFiles, "get">;
  memory: { serial<T>(fn: () => Promise<T>): Promise<T> };
  sessions: { memoryMaintenance?: boolean };
  logger: { info(message: string, record: Receipt): void };
};
function filename(value: unknown) {
  check(typeof value === "string" && value.length <= 255 && value.trim() && !/^[.]+$/.test(value) &&
    !/[/\\:<>"|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value), "请检查文件名");
  return value;
}
function decodeFile(input: any): PersonaTransferFile {
  const { data } = input;
  check(typeof data === "string" && data.length <= Math.ceil(MAX_BYTES / 3) * 4, "文件不能超过 4 MiB");
  const bytes = Buffer.from(data, "base64");
  check(bytes.length > 0 && bytes.length <= MAX_BYTES && bytes.toString("base64") === data, "文件为空、过大或编码无效");
  return { filename: filename(input.filename), bytes };
}
function draft(value: any) {
  exact(value, ["name", "prompt"]);
  const { name, prompt } = value;
  check(typeof name === "string" && name.trim() && name.length <= 100 && !/[\u0000-\u001f\ud800-\udfff]/u.test(name),
    "请填写有效的人格名称，最多 100 个字符");
  check(typeof prompt === "string" && prompt.trim() && !/[\ud800-\udfff]/u.test(prompt) &&
    Buffer.byteLength(prompt) <= 32768, "人格提示词不能为空，且不能超过 32 KiB");
  return { name: name.trim(), prompt };
}

// Errors from parsers and writers can contain complete files and prompts.
async function invoke<T>(fn: () => T | Promise<T>, signal: AbortSignal, message: string): Promise<T> {
  signal.throwIfAborted();
  const stop = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  let abort!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(new TransferError(message));
    stop.addEventListener("abort", abort, { once: true });
  });
  try { return await Promise.race([fn(), interrupted]); }
  catch { throw new TransferError(message); }
  finally { stop.removeEventListener("abort", abort); }
}

/** One pending operation per console document. No browser or plugin owns the approved payload. */
export class PersonaTransfers {
  private registry: PersonaTransferRegistry;
  private services: Services;
  private now: () => number;
  private pending = new Map<string, Ticket>();
  private busy = new Set<string>();
  private records: Receipt[] = [];

  constructor(registry: PersonaTransferRegistry, services: Services, now = Date.now) {
    this.registry = registry;
    this.services = services;
    this.now = now;
  }
  reset() {
    for (const entry of this.pending.values()) entry.clear();
  }
  private log(item: Request, action: Action, result: string, persona = "") {
    const record = { at: new Date(this.now()).toISOString(), plugin: item.plugin.id, action, persona, result };
    this.records.unshift(record);
    this.records.length = Math.min(this.records.length, 50);
    this.services.logger.info("人格单次授权", record);
  }
  private guard(item: Request, alive: () => boolean) {
    check(alive() && !this.services.sessions.memoryMaintenance && this.now() < item.expires, invalid);
    this.registry.lookup(item.plugin.id, item.plugin.instance);
  }
  private remember(item: Preview, alive: () => boolean) {
    this.guard(item, alive);
    check(!this.pending.has(item.tab) && this.pending.size < 64, "已有待确认操作，请取消后重试");
    const key = nonce();
    const clear = () => {
      clearTimeout(timer);
      item.plugin.signal.removeEventListener("abort", revoked);
      this.pending.delete(item.tab);
    };
    const revoke = (result: string) => {
      clear();
      this.log(item, item.stage === "export" ? "export" : "import", result, item.stage === "export" ? item.id : "");
    };
    const revoked = () => revoke("插件已停用");
    const timer = setTimeout(() => revoke("已超时"), item.expires - this.now()).unref();
    item.plugin.signal.addEventListener("abort", revoked, { once: true });
    this.pending.set(item.tab, { key, value: item, clear });
    return key;
  }
  private take(input: any, session: string, stage?: Preview["stage"]) {
    const ticket = this.pending.get(input.tab);
    check(ticket && ticket.key === input.ticket && ticket.value.session === session, invalid);
    const item = ticket.value;
    // Consume synchronously before any asynchronous check, I/O or callback.
    ticket.clear();
    if (stage) check(item.stage === stage && item.plugin.id === input.plugin && item.plugin.instance === input.instance, invalid);
    return item;
  }
  private snapshot(revision: string) {
    const snapshot = this.services.modelConfig.snapshot();
    check(snapshot.revision === revision, outdated);
    return snapshot;
  }

  async handle(input: any, session: string, signal: AbortSignal, authorized: () => boolean) {
    const alive = () => !signal.aborted && authorized();
    check(alive() && session && typeof input?.tab === "string" && /^[a-f0-9]{32}$/.test(input.tab), invalid);
    const { tab, action } = input;
    if (action === "list") return { plugins: this.registry.list(), records: this.records.slice() };
    check(!this.busy.has(tab), "本页面正在处理上一次操作");
    this.busy.add(tab);
    try {
      if (action === "cancel") {
        const item = this.take(input, session);
        this.log(item, item.stage === "export" ? "export" : "import", "已取消", item.stage === "export" ? item.id : "");
        return { ok: true };
      }
      const base = ["tab", "action", "plugin", "instance"];
      if (action === "confirm") {
        check(input.direction === "import" || input.direction === "export");
        const item = this.take(input, session, input.direction);
        exact(input, [...base, "ticket", "direction"]);
        check(item.stage !== "edit", invalid);
        return await this.confirm(item, signal, alive);
      }
      if (action === "previewImport") {
        exact(input, [...base, "ticket", "name", "prompt"]);
        const item = this.take(input, session, "edit");
        this.guard(item, alive);
        this.snapshot(item.configRevision);
        const value = draft({ name: input.name, prompt: input.prompt });
        const ticket = this.remember({ ...item, stage: "import", draft: value }, alive);
        return { ticket, ...value };
      }
      check(action === "previewExport" || action === "parse");
      const plugin = this.registry.lookup(input.plugin, input.instance);
      const request = { session, tab, plugin, configRevision: input.configRevision, expires: this.now() + TTL };
      this.guard(request, alive);
      const snapshot = this.snapshot(input.configRevision);
      const previous = this.pending.get(tab);
      if (previous) {
        check(previous.value.session === session, invalid);
        previous.clear();
      }
      if (action === "parse") {
        exact(input, [...base, "filename", "data", "configRevision"]);
        const parse = plugin.adapter.parse;
        check(parse, unavailable);
        const file = decodeFile(input);
        const value = draft(await invoke(() => parse(file), AbortSignal.any([signal, plugin.signal]), "插件解析文件失败，请检查文件格式"));
        this.snapshot(input.configRevision);
        return { ticket: this.remember({ ...request, stage: "edit" }, alive), ...value };
      }
      exact(input, [...base, "configRevision", "id", "fields", ...(Object.hasOwn(input, "revision") ? ["revision"] : [])]);
      const { id, fields } = input;
      check(plugin.adapter.serialize, unavailable);
      check(Array.isArray(fields) && fields.length && fields.length <= 2 && new Set(fields).size === fields.length &&
        fields.every(key => key === "name" || key === "prompt"), "请选择支持的导出字段");
      const persona = snapshot.personas.find(p => p.id === id);
      check(persona, "人格不存在");
      const { revision, prompt } = await this.services.personaFiles.get(id);
      check(input.revision === undefined || input.revision === revision, outdated);
      this.snapshot(input.configRevision);
      const selected = { ...(fields.includes("name") && { name: persona.name }), ...(fields.includes("prompt") && { prompt }) };
      const ticket = this.remember({ ...request, stage: "export", id, revision, fields: selected }, alive);
      return { ticket, name: persona.name, ...(fields.includes("prompt") && { prompt }) };
    } finally { this.busy.delete(tab); }
  }

  private async confirm(item: Exclude<Preview, { stage: "edit" }>, signal: AbortSignal, alive: () => boolean) {
    const { adapter, signal: pluginSignal } = item.plugin;
    const guard = () => this.guard(item, alive);
    let handedOff = false;
    try {
      guard();
      this.snapshot(item.configRevision);
      if (item.stage === "import") {
        const saved = await this.services.memory.serial(() => this.services.modelConfig.importPersona({
          ...item.draft, configRevision: item.configRevision,
        }, guard));
        this.log(item, "import", "已创建", saved.persona.id);
        if (adapter.onImported && !pluginSignal.aborted) {
          void invoke(() => adapter.onImported!(), pluginSignal, "通知失败").catch(() => {});
        }
        return { created: true, configRevision: saved.config.revision };
      }
      // Recheck the file even for name-only selections. Send only the exact frozen preview.
      const file = await this.services.personaFiles.get(item.id);
      this.snapshot(item.configRevision);
      check(file.revision === item.revision, outdated);
      guard();
      handedOff = true;
      const value = await invoke(() => adapter.serialize!({ ...item.fields }),
        AbortSignal.any([signal, pluginSignal]), "已授权交付，但插件未能生成文件，请勿自动重试");
      check(value?.bytes instanceof Uint8Array && value.bytes.byteLength > 0 && value.bytes.byteLength <= MAX_BYTES,
        "插件生成的文件为空或超过 4 MiB");
      const result = { filename: filename(value.filename), data: Buffer.from(value.bytes).toString("base64") };
      this.log(item, "export", "已交付", item.id);
      return result;
    } catch (error) {
      this.log(item, item.stage, handedOff ? "已授权交付，生成文件失败" : "未完成", item.stage === "export" ? item.id : "");
      if (error instanceof TransferError) throw error;
      throw new TransferError(item.stage === "import"
        ? "未能创建人格，请检查名称是否重复或配置是否变化，重新预览后再试" : "无法核对人格，请重新预览");
    }
  }
}
