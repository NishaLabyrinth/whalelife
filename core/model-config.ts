/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import type { CacheCostBaseline } from "./cache-advice.ts";
import type { Diagnostics } from "./diagnostics.ts";
import { createHash, randomUUID } from "node:crypto";
import { timezone } from "./time.ts";
import { readFileSync } from "node:fs";
import { readFile, writeFile, rename, unlink, mkdir } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Logger } from "./logger.ts";
import { proxyURL, timeoutSeconds, withModelResponse } from "./model-http.ts";
import { normalizeProxyURL, proxyAddressError, redactProxyURL } from "./network-proxy.ts";
import { defaultDownloadMode, normalizeDownloadSettings, type DownloadSettings } from "./download-sources.ts";
import { defaultCallTimeoutMs, validCallTimeout, validCallTimeoutId } from "./plugin-process.ts";
import { normalizeHibernation, hibernationFromRuntime, hibernationToRuntime, type HibernationSettings } from "./plugin-hibernation.ts";
import type { ModelConnection } from "./model-connection.ts";
import type { ModelPreset } from "./plugin-api.ts";
import { modelContextMetadata } from "./model-context.ts";
import { isOfficialClaude } from "./claude-compat.ts";
import { CLAUDE_CUSTOM_CACHE_CONTROL_ERROR } from "./claude-native.ts";
import { reasoningLanguageMessages } from "./reasoning-language.ts";
import { validateReasoningCompatibility, type ReasoningCompatibility } from "./reasoning-compatibility.ts";

export const MODEL_TYPES = [
  "chat",
  "embedding",
  "rerank",
  "image",
  "stt",
  "tts",
  "custom",
] as const;
export type ModelType = (typeof MODEL_TYPES)[number];
export const MODEL_ROLES = [
  "chat",
  "embedding",
  "rerank",
  "image",
  "stt",
  "tts",
] as const;
type ModelRole = (typeof MODEL_ROLES)[number];
export interface ProviderConfig {
  id: string;
  name: string;
  protocol: string;
  base_url: string;
  api_key: string;
  enabled: boolean;
  timeout_seconds: number;
  proxy_url: string;
}
export interface ModelDefinition {
  id: string;
  name: string;
  provider: string;
  model: string;
  type: ModelType;
  enabled: boolean;
  parameters: Record<string, unknown>;
  dimensions: number | null;
  context_window?: number | null;
  reasoning_language?: "zh";
  reasoning_compatibility?: ReasoningCompatibility;
  cache_prefix_for?: string;
  cache_cost_baseline?: CacheCostBaseline;
}
// A masked legacy value must stay distinct from an empty URL (opt in to the environment).
function storedProxyURL(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) return "";
  const url = normalizeProxyURL(value);
  if (url) return url;
  const masked = redactProxyURL(value);
  return /^http:\/\/\*\*\*@[^/?#@]+$/.test(masked) ? masked : "[旧代理地址已隐藏]";
}

export class ModelConfigError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "ModelConfigError";
    this.status = status;
  }
}
const hash = (raw: string) => createHash("sha256").update(raw).digest("hex");
// Internal binding to the tested route. Never include the digest in browser/plugin snapshots.
function cacheConnectionKey(provider: ProviderConfig, model: ModelDefinition) {
  return hash(JSON.stringify([provider.id, provider.protocol, provider.base_url.replace(/\/+$/, ""),
    provider.api_key, provider.proxy_url || "", model.id, model.type, model.model,
    model.parameters ?? {}, model.reasoning_compatibility ?? null]));
}
const parseConfig = (raw: string) => {
  try {
    return JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    throw new ModelConfigError("配置文件不是有效的 JSON，请修复后重试");
  }
};
const object = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const validId = (value: unknown) =>
  typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(value);
const validProtocol = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z][a-z0-9._-]{0,63}$/.test(value);
function text(value: unknown, field: string, max = 200): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    /[\u0000-\u001f]/.test(value)
  )
    throw new ModelConfigError(
      `${field}不能为空、包含控制字符或超过 ${max} 字符`,
    );
  return value.trim();
}
function id(value: unknown, field: string): string {
  if (!validId(value))
    throw new ModelConfigError(
      `${field}需为 1–80 个字母、数字、点、短横线或下划线，且以字母或数字开头`,
    );
  return value as string;
}
function baseURL(value: unknown): string {
  let url: URL;
  try {
    url = new URL(text(value, "API 地址", 2048));
  } catch {
    throw new ModelConfigError("API 地址必须是完整的 HTTP 或 HTTPS 地址");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new ModelConfigError(
      "API 地址仅支持 HTTP/HTTPS，不可包含用户名、密码、查询参数或片段",
    );
  return url.href.replace(/\/+$/, "");
}
const RESERVED = new Set([
  "model",
  "messages",
  "tools",
  "tool_choice",
  "stream",
  "stream_options",
  "input",
  "api_key",
  "api-key",
  "authorization",
  "headers",
  "base_url",
  "url",
  "__proto__",
  "prototype",
  "constructor",
  "password",
  "secret",
  "token",
  "context_window",
  "reasoning_compatibility",
]);
export function validateModelParameters(
  value: unknown,
): Record<string, unknown> {
  if (value === undefined) return {};
  if (!object(value)) throw new ModelConfigError("模型参数必须是 JSON 对象");
  const raw = JSON.stringify(value);
  if (raw.length > 16384) throw new ModelConfigError("模型参数不能超过 16 KiB");
  const visit = (entry: unknown, depth: number) => {
    if (depth > 12) throw new ModelConfigError("模型参数嵌套过深");
    if (typeof entry === "number" && !Number.isFinite(entry))
      throw new ModelConfigError("模型参数包含无效数字");
    if (Array.isArray(entry)) {
      for (const child of entry) visit(child, depth + 1);
    } else if (object(entry))
      for (const [key, child] of Object.entries(entry)) {
        if (RESERVED.has(key.toLowerCase()))
          throw new ModelConfigError(
            "模型参数不能覆盖模型、消息、工具、请求地址、认证字段或上下文窗口",
          );
        visit(child, depth + 1);
      }
    else if (
      !["string", "number", "boolean"].includes(typeof entry) &&
      entry !== null
    )
      throw new ModelConfigError("模型参数只支持 JSON 值");
  };
  visit(value, 0);
  return JSON.parse(raw);
}

function expectedDimensions(value: unknown, type: ModelType): number | null {
  if (value === undefined || value === null) return null;
  if (type !== "embedding")
    throw new ModelConfigError("预期向量维度仅适用于 Embedding 模型");
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > 65536
  )
    throw new ModelConfigError("预期向量维度必须为空或 1–65536 的整数");
  return value;
}

function contextWindow(value: unknown, type: ModelType): number | null {
  if (value === undefined || value === null) return null;
  if (type !== "chat") throw new ModelConfigError("上下文窗口仅适用于对话模型");
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > 10000000
  )
    throw new ModelConfigError(
      "上下文窗口必须为空或 1–10000000 的整数（token）",
    );
  return value;
}

function readProvider(
  p: any,
  old?: ProviderConfig,
  draft = false,
): ProviderConfig {
  if (!object(p)) throw new ModelConfigError("提供商配置格式无效");
  const providerId = draft && !p.id ? "draft-provider" : id(p.id, "提供商 ID");
  if (!validProtocol(p.protocol))
    throw new ModelConfigError("协议标识需为1–64个小写字母、数字、点、短横线或下划线，并以字母开头");
  if (typeof p.enabled !== "boolean")
    throw new ModelConfigError("提供商 enabled 必须是布尔值");
  const url = baseURL(p.base_url);
  if (p.api_key !== undefined && typeof p.api_key !== "string")
    throw new ModelConfigError("API Key 必须是字符串");
  if (p.clear_key !== undefined && typeof p.clear_key !== "boolean")
    throw new ModelConfigError("clear_key 必须是布尔值");
  const supplied = typeof p.api_key === "string" ? p.api_key.trim() : "";
  if (supplied.length > 4096 || /[\r\n]/.test(supplied))
    throw new ModelConfigError("API Key 格式无效");
  if (
    old?.api_key &&
    !supplied &&
    p.clear_key !== true &&
    (baseURL(old.base_url) !== url || old.protocol !== p.protocol)
  )
    throw new ModelConfigError(
      "修改 API 地址或协议后请重新输入密钥，或明确清除旧密钥",
    );
  if (supplied && p.clear_key === true)
    throw new ModelConfigError("不能同时输入新密钥并清除密钥");
  return {
    id: providerId,
    name: text(
      p.name ?? (draft ? (old?.name ?? "草稿提供商") : undefined),
      "提供商名称",
    ),
    protocol: p.protocol,
    base_url: url,
    enabled: p.enabled,
    api_key: p.clear_key === true ? "" : supplied || old?.api_key || "",
    timeout_seconds: timeoutSeconds(p.timeout_seconds),
    proxy_url: proxyURL(p.proxy_url),
  };
}

function readModel(
  m: any,
  draft = false,
  detectDimensions = false,
  old?: ModelDefinition,
): ModelDefinition {
  if (!object(m)) throw new ModelConfigError("模型配置格式无效");
  if (!MODEL_TYPES.includes(m.type)) throw new ModelConfigError("模型用途无效");
  if (typeof m.enabled !== "boolean")
    throw new ModelConfigError("模型 enabled 必须是布尔值");
  const compatibility = validateReasoningCompatibility(
    m.reasoning_compatibility === undefined ? old?.reasoning_compatibility : m.reasoning_compatibility,
  );
  const language = m.reasoning_language === undefined ? old?.reasoning_language : m.reasoning_language;
  if (compatibility && m.type !== "chat")
    throw new ModelConfigError("思考字段兼容设置仅适用于对话模型");
  return {
    id: draft && !m.id ? "draft-model" : id(m.id, "模型 ID"),
    name: text(m.name ?? (draft ? m.model : undefined), "模型显示名称"),
    provider: m.provider,
    model: text(m.model, "模型标识", 300),
    type: m.type,
    enabled: m.enabled,
    parameters: validateModelParameters(m.parameters),
    dimensions: detectDimensions
      ? null
      : expectedDimensions(m.dimensions, m.type),
    context_window: contextWindow(m.context_window, m.type),
    ...(language == null ? {} : { reasoning_language: language }),
    ...(compatibility ? { reasoning_compatibility: compatibility } : {}),
  };
}

/** Scope Google-specific wire behavior to its own OpenAI-compatible Gemini endpoint. */
export function isOfficialGemini(provider: any): boolean {
  if ((provider?.protocol ?? "openai-compatible") !== "openai-compatible" ||
      !/^(?:models\/)?gemini-/.test(provider?.model)) return false;
  try {
    const url = new URL(provider.base_url);
    return url.origin === "https://generativelanguage.googleapis.com" && !url.username && !url.password &&
      /^\/v1(?:beta)?\/openai\/?$/.test(url.pathname) && !url.search && !url.hash;
  } catch { return false; }
}

/** Validation is descriptive: old invalid records remain visible, never silently moved. */
export function modelConfigurationError(
  model: Pick<ModelDefinition, "type" | "reasoning_language" | "reasoning_compatibility">,
  provider?: Pick<ProviderConfig, "protocol" | "base_url">,
): string | null {
  if (!provider) return "模型引用的提供商不存在";
  if (!validProtocol(provider.protocol)) return "提供商协议标识无效";
  if (model.reasoning_language != null) {
    if (model.reasoning_language !== "zh") return "思考语言只能选择跟随模型或优先中文";
    if (model.type !== "chat" || provider.protocol !== "openai-compatible")
      return "思考语言仅适用于 OpenAI 兼容协议的对话模型";
  }
  if (model.reasoning_compatibility && (model.type !== "chat" || provider.protocol !== "openai-compatible"))
    return "思考字段兼容设置仅适用于 OpenAI 兼容协议的对话模型";
  let host: string;
  try {
    host = new URL(provider.base_url).hostname.toLowerCase();
  } catch {
    return "提供商 API 地址无效";
  }
  if (
    (host === "deepseek.com" || host.endsWith(".deepseek.com")) &&
    model.type !== "chat"
  )
    return "DeepSeek 官方接口仅支持对话模型，不能作为 Embedding 等模型的服务；请选择对应的提供商";
  if (provider.protocol === "dashscope" && model.type !== "embedding")
    return "DashScope 原生协议当前仅支持 Embedding；对话模型请使用 OpenAI 兼容协议";
  return null;
}

function claudeCustomCacheControlError(
  model: Pick<ModelDefinition, "type" | "model" | "parameters">,
  provider?: Pick<ProviderConfig, "protocol" | "base_url">,
): string | null {
  return model.type === "chat" &&
    isOfficialClaude({ ...provider, model: model.model }) &&
    Object.hasOwn(model.parameters ?? {}, "cache_control")
    ? CLAUDE_CUSTOM_CACHE_CONTROL_ERROR
    : null;
}

const presetFields = new Set(["id", "label", "types", "protocol", "baseUrl", "mark", "note"]);

/** Validate public defaults with the same protocol and endpoint rules as a saved connection. */
export function normalizeModelPreset(input: unknown): ModelPreset {
  if (!object(input) || Object.keys(input).some(key => !presetFields.has(key)))
    throw new ModelConfigError("模型预设只能提供公开的连接信息");
  const { types, protocol, baseUrl, label, mark, note } = input;
  if (!Array.isArray(types) || !types.length || types.length > MODEL_TYPES.length ||
      new Set(types).size !== types.length || ![...types].every(type => MODEL_TYPES.includes(type)))
    throw new ModelConfigError("请选择有效且不重复的模型类型");
  if (typeof baseUrl !== "string" || !/^https?:\/\//i.test(baseUrl) || /[\s\\?#]/.test(baseUrl))
    throw new ModelConfigError("模型预设需要完整的 HTTP 或 HTTPS 服务地址");
  // Saving the draft validates the normalized URL again after percent encoding.
  const endpoint = text(baseURL(baseUrl), "API 地址", 2048);
  for (const type of types) {
    const issue = modelConfigurationError({ type }, { protocol, base_url: endpoint });
    if (issue) throw new ModelConfigError(issue);
  }
  const display = (value: unknown, field: string, max: number) => {
    const result = text(value, field, max);
    if (/\p{Bidi_Control}/u.test(result)) throw new ModelConfigError("预设文字不能包含双向控制字符");
    return result;
  };
  return {
    id: id(input.id, "预设 ID"), label: display(label, "预设名称", 80),
    types: [...types], protocol, baseUrl: endpoint,
    ...(mark === undefined ? {} : { mark: display(mark, "预设标记", 4) }),
    ...(note === undefined ? {} : { note: display(note, "预设说明", 240) }),
  };
}

function modelRecord(model: ModelDefinition) {
  return {
    id: model.id,
    name: model.name,
    provider: model.provider,
    model: model.model,
    type: model.type,
    enabled: model.enabled !== false,
    parameters: model.parameters ?? {},
    dimensions: model.dimensions ?? null,
    context_window: model.context_window ?? null,
    ...(model.reasoning_language != null ? { reasoning_language: model.reasoning_language } : {}),
    ...(model.reasoning_compatibility ? { reasoning_compatibility: model.reasoning_compatibility } : {}),
  };
}

// The selected legacy provider is migrated explicitly; array order never selects a model.
function normalize(config: any) {
  const legacy = Array.isArray(config.providers) ? config.providers : [];
  const migrating = !Array.isArray(config.models);
  const models: ModelDefinition[] = migrating
    ? []
    : structuredClone(config.models).map((m: ModelDefinition) => ({
        ...m,
        dimensions: m.dimensions ?? null,
        context_window: m.context_window ?? null,
      }));
  const legacyModel = new Map<string, string>();
  for (const provider of legacy) {
    if (
      migrating &&
      typeof provider.model === "string" &&
      provider.model.trim()
    ) {
      const modelId = `${provider.id}-chat`;
      models.push({
        id: modelId,
        name: provider.model,
        provider: provider.id,
        model: provider.model,
        type: "chat",
        enabled: provider.enabled !== false,
        parameters: {},
        dimensions: null,
        context_window: null,
      });
      legacyModel.set(provider.id, modelId);
    }
  }
  const providers: ProviderConfig[] = legacy.map((p: any) => ({
    id: p.id,
    name: p.name || p.id,
    protocol: p.protocol ?? "openai-compatible",
    base_url:
      typeof p.base_url === "string" ? p.base_url.replace(/\/+$/, "") : "",
    api_key: typeof p.api_key === "string" ? p.api_key : "",
    enabled: p.enabled !== false,
    timeout_seconds: p.timeout_seconds ?? 120,
    proxy_url: p.proxy_url ?? "",
  }));
  const bindings: Record<ModelRole, string | null> = Object.fromEntries(
    MODEL_ROLES.map((role) => [role, config.model_bindings?.[role] ?? null]),
  ) as any;
  const personas = structuredClone(config.personas ?? {});
  if (migrating) {
    const selected = config.channels?.web?.persona;
    const chosen = legacyModel.get(personas[selected]?.provider) ?? null;
    bindings.chat = config.model_bindings?.chat ?? chosen;
    for (const [personaId, persona] of Object.entries<any>(personas)) {
      if (persona.model === undefined) {
        const previous = legacyModel.get(persona.provider) ?? null;
        persona.model =
          personaId === selected || previous === bindings.chat
            ? null
            : previous;
      }
    }
  }
  return {
    providers,
    models,
    bindings,
    personas,
    activePersona: config.channels?.web?.persona,
    channelReasoningVisible: config.channel_reasoning_visible === true,
    openBrowserOnStart: config.web?.open_browser_on_start !== false,
    timezone: timezone(config.timezone),
  };
}

export function resolveChatModel(
  config: any,
  personaId?: string,
): ProviderConfig & {
  model: string;
  parameters: Record<string, unknown>;
  model_id?: string;
  context_window: number | null;
  reasoning_language?: "zh";
  reasoning_compatibility?: ReasoningCompatibility;
  cache_prefix_optimized?: true;
} {
  if (!Array.isArray(config.models)) {
    const item = personaId ? config.personas?.[personaId] : undefined;
    const provider = config.providers?.find(
      (p: any) => p.id === item?.provider,
    );
    if (!provider || !provider.model || provider.enabled === false)
      throw new ModelConfigError("请先在模型配置中为人格选择可用的对话模型");
    const error = modelConfigurationError(
      { type: "chat" },
      { ...provider, protocol: provider.protocol ?? "openai-compatible" },
    );
    if (error) throw new ModelConfigError(error);
    if ((provider.protocol ?? "openai-compatible") !== "openai-compatible")
      throw new ModelConfigError("此模型协议由插件调用，不能用于主干对话");
    return {
      ...provider,
      parameters: validateModelParameters(provider.parameters),
      context_window: null,
    };
  }
  const selected =
    (personaId ? config.personas?.[personaId]?.model : null) ??
    config.model_bindings?.chat;
  return resolveModel(config, selected);
}

export function resolveModel(config: any, selected: string) {
  const model = config.models.find((m: any) => m.id === selected);
  if (!model || model.enabled === false || model.type !== "chat")
    throw new ModelConfigError("请先在模型配置中选择已启用的对话模型");
  const provider = config.providers.find((p: any) => p.id === model.provider);
  if (!provider || provider.enabled === false)
    throw new ModelConfigError("对话模型的提供商不存在或已停用");
  const error = modelConfigurationError(model, provider);
  if (error) throw new ModelConfigError(error);
  if (provider.protocol !== "openai-compatible")
    throw new ModelConfigError("此模型协议由插件调用，不能用于主干对话");
  return {
    ...provider,
    model: model.model,
    model_id: model.id,
    ...(model.cache_prefix_for && model.cache_prefix_for === cacheConnectionKey(provider, model)
      ? { cache_prefix_optimized: true as const } : {}),
    parameters: validateModelParameters(model.parameters),
    context_window: contextWindow(model.context_window, model.type),
    ...(model.reasoning_language === "zh" ? { reasoning_language: "zh" as const } : {}),
    ...(validateReasoningCompatibility(model.reasoning_compatibility)
      ? { reasoning_compatibility: validateReasoningCompatibility(model.reasoning_compatibility) } : {}),
  };
}

type ConsoleAccessSettings = {
  host: string;
  lan_enabled: boolean;
  lan_address?: string;
  password: string;
};

export class ModelConfig {
  diagnostics?: Diagnostics;
  file: string;
  config: any;
  logger: Logger;
  revision: string;
  source: any;
  queue: Promise<unknown> = Promise.resolve();
  private compatibilityRunning = false;
  constructor(root: string, config: any, logger: Logger) {
    this.file = join(root, "config", "config.json");
    this.config = config;
    this.logger = logger;
    const raw = readFileSync(this.file, "utf8");
    this.revision = hash(raw);
    this.source = normalize(parseConfig(raw));
    this.apply();
  }
  private protectKeys(providers: Array<{ api_key?: unknown }>) {
    for (const provider of providers)
      if (
        typeof provider.api_key === "string" &&
        provider.api_key &&
        !this.logger.secrets.includes(provider.api_key)
      )
        this.logger.secrets.push(provider.api_key);
  }
  private apply() {
    this.config.timezone = this.source.timezone;
    this.config.channel_reasoning_visible = this.source.channelReasoningVisible;
    if (this.config.web) this.config.web.open_browser_on_start = this.source.openBrowserOnStart;
    this.protectKeys(this.source.providers);
    this.config.providers = this.source.providers;
    this.config.models = this.source.models;
    this.config.model_bindings = this.source.bindings;
    this.config.personas = structuredClone(this.source.personas);
    if (this.config.channels?.web)
      this.config.channels.web.persona = this.source.activePersona;
  }
  snapshot() {
    const raw = readFileSync(this.file, "utf8");
    if (hash(raw) !== this.revision) {
      this.source = normalize(parseConfig(raw));
      this.revision = hash(raw);
      this.apply();
      this.logger.info("模型配置已从磁盘刷新");
    }
    return {
      revision: this.revision,
      openBrowserOnStart: this.source.openBrowserOnStart,
      channelReasoningVisible: this.source.channelReasoningVisible,
      timezone: this.source.timezone,
      providers: this.source.providers.map(
        ({ api_key, ...p }: ProviderConfig) => ({
          ...p,
          has_key: Boolean(api_key),
        }),
      ),
      models: this.source.models.map((m: ModelDefinition) => ({
        id: m.id,
        name: m.name,
        provider: m.provider,
        model: m.model,
        type: m.type,
        enabled: m.enabled !== false,
        parameters: validateModelParameters(m.parameters),
        dimensions: m.dimensions ?? null,
        context_window: m.context_window ?? null,
        ...(m.reasoning_language != null ? { reasoning_language: m.reasoning_language } : {}),
        ...(validateReasoningCompatibility(m.reasoning_compatibility)
          ? { reasoning_compatibility: validateReasoningCompatibility(m.reasoning_compatibility) } : {}),
        configuration_error: modelConfigurationError(
          m,
          this.source.providers.find(
            (p: ProviderConfig) => p.id === m.provider,
          ),
        ),
      })),
      bindings: { ...this.source.bindings },
      activePersona: this.source.activePersona,
      personas: Object.entries<any>(this.source.personas).map(([id, p]) => ({
        id,
        name: p.name || id,
        model: p.model ?? null,
      })),
    };
  }
  /** Backend-only credential access. Browser snapshots deliberately omit this. */
  connection(selected: string): ModelConnection {
    id(selected, "模型配置 ID");
    this.snapshot();
    const rawModel = this.source.models.find((m: ModelDefinition) => m.id === selected);
    if (!rawModel) throw new ModelConfigError("模型配置不存在");
    const model = readModel(rawModel);
    if (!model.enabled) throw new ModelConfigError("模型配置已停用");
    const rawProvider = this.source.providers.find((p: ProviderConfig) => p.id === model.provider);
    if (!rawProvider) throw new ModelConfigError("模型引用的提供商不存在");
    const provider = readProvider(rawProvider);
    if (!provider.enabled) throw new ModelConfigError("模型提供商已停用");
    const error = modelConfigurationError(model, provider);
    if (error) throw new ModelConfigError(error);
    return structuredClone({
      id: model.id, name: model.name, model: model.model, type: model.type,
      provider_id: provider.id, provider_name: provider.name, protocol: provider.protocol,
      base_url: provider.base_url, api_key: provider.api_key,
      timeout_seconds: provider.timeout_seconds, proxy_url: provider.proxy_url,
      parameters: model.parameters, dimensions: model.dimensions,
      context_window: model.context_window ?? null,
      ...(model.reasoning_compatibility ? { reasoning_compatibility: model.reasoning_compatibility } : {}),
    });
  }
  save(input: any) {
    if (Array.isArray(input?.providers)) this.protectKeys(input.providers);
    const task = this.queue.then(() => this.write(input));
    this.queue = task.catch(() => {});
    return task;
  }
  setOpenBrowserOnStart(enabled: unknown) {
    if (typeof enabled !== "boolean") throw new ModelConfigError("启动时自动打开控制台须设为开启或关闭");
    const task = this.queue.then(async () => {
      const raw = await readFile(this.file, "utf8");
      const disk = parseConfig(raw);
      disk.web ??= {};
      disk.web.open_browser_on_start = enabled;
      return this.persist(disk, hash(raw), "控制台启动设置已保存");
    });
    this.queue = task.catch(() => {});
    return task;
  }
  setChannelReasoningVisible(enabled: unknown, revision: unknown) {
    if (typeof enabled !== "boolean") throw new ModelConfigError("渠道思考过程须设为开启或关闭");
    const task = this.queue.then(async () => {
      const raw = await readFile(this.file, "utf8");
      if (revision !== this.revision || hash(raw) !== revision)
        throw new ModelConfigError("配置已变化，请刷新后重试", 409);
      const disk = parseConfig(raw);
      disk.channel_reasoning_visible = enabled;
      return this.persist(disk, this.revision, "渠道思考过程设置已保存");
    });
    this.queue = task.catch(() => {});
    return task;
  }
  setConsoleAccess(
    revision: string,
    { host, lan_enabled, lan_address, password }: ConsoleAccessSettings,
    expected?: ConsoleAccessSettings,
  ) {
    const task = this.queue.then(async () => {
      const raw = await readFile(this.file, "utf8");
      if (!revision || revision !== this.revision || hash(raw) !== revision)
        throw new ModelConfigError("控制台配置已变化，请刷新后重新编辑", 409);
      const disk = parseConfig(raw);
      disk.web ??= {};
      // A newly opened window can have the latest revision while the listener still
      // has the settings from before an external edit. Preserve that edit as well.
      if (expected && (
        (disk.web.host ?? "127.0.0.1") !== expected.host ||
        (disk.web.lan_enabled === true) !== expected.lan_enabled ||
        disk.web.lan_address !== expected.lan_address ||
        String(disk.web.password ?? "") !== expected.password
      )) throw new ModelConfigError("控制台访问设置已在配置文件中修改，请重启加载后再编辑", 409);
      disk.web.host = host;
      disk.web.lan_enabled = lan_enabled;
      disk.web.password = password;
      if (lan_address === undefined) delete disk.web.lan_address;
      else disk.web.lan_address = lan_address;
      // The listener owns the active binding and credentials until the switch completes.
      return this.persist(disk, revision, "控制台访问设置已保存");
    });
    this.queue = task.catch(() => {});
    return task;
  }
  /** 下载源独立于出网代理，关闭代理时仍可使用镜像。 */
  networkSettings() {
    const raw = readFileSync(this.file, "utf8");
    const disk = parseConfig(raw);
    const network = disk.network ?? {};
    let downloads: Required<DownloadSettings>;
    try { downloads = normalizeDownloadSettings(network); }
    catch {
      // 与启动时一致。手改的无效地址可能含凭据，不能回传给浏览器。
      downloads = { download_mode: "github", mirror_url: "" };
    }
    return {
      revision: hash(raw),
      settings: {
        ...downloads,
        enabled: network.enabled === true,
        url: storedProxyURL(network.url),
        no_proxy: typeof network.no_proxy === "string" ? network.no_proxy : "",
        direct_fallback: network.direct_fallback === true,
      },
    };
  }
  setNetworkSettings(revision: string, settings: DownloadSettings & { enabled?: boolean; url?: string; no_proxy?: string; direct_fallback?: boolean }) {
    const task = this.queue.then(async () => {
      const raw = await readFile(this.file, "utf8");
      if (!revision || hash(raw) !== revision)
        throw new ModelConfigError("网络设置已变化，请刷新后重新编辑", 409);
      const disk = parseConfig(raw);
      const next = { ...disk.network, ...settings };
      const enabled = next.enabled === true;
      const no_proxy = typeof next.no_proxy === "string" ? next.no_proxy : "";
      const rawURL = typeof next.url === "string" ? next.url.trim() : "";
      let url = normalizeProxyURL(rawURL);
      if (rawURL && !url) {
        // v0.1.25 accepted proxy credentials. A download-only edit must neither
        // erase a legacy URL nor replace it with its mask or an environment proxy.
        const old = disk.network;
        if (!old?.url || (settings.url !== undefined && rawURL !== storedProxyURL(old.url)) ||
            (enabled && (old.enabled !== true || no_proxy !== (old.no_proxy ?? ""))))
          throw new ModelConfigError(proxyAddressError, 400);
        url = old.url;
      }
      const downloads = normalizeDownloadSettings(next);
      // 独立开关默认关闭；旧配置没有这个键时保持原样（不回退直连），不往磁盘写多余字段。
      const directFallback = next.direct_fallback === true;
      const known: Record<string, unknown> = { enabled, url, no_proxy, ...downloads };
      if (directFallback || (disk.network && Object.hasOwn(disk.network, "direct_fallback"))) known.direct_fallback = directFallback;
      if (enabled || url || no_proxy || directFallback || downloads.download_mode !== defaultDownloadMode || downloads.mirror_url ||
          Object.keys(disk.network ?? {}).some(key => !Object.hasOwn(known, key)))
        disk.network = { ...disk.network, ...known };
      else delete disk.network;
      await this.persist(disk, revision, "网络设置已保存");
      this.config.network = disk.network;
      return this.networkSettings();
    });
    this.queue = task.catch(() => {});
    return task;
  }
  private readRuntimeSettings() {
    let raw: string;
    try {
      raw = readFileSync(this.file, "utf8");
    } catch {
      throw new ModelConfigError("无法读取插件运行设置，请检查配置文件和权限。", 500);
    }
    return { disk: parseConfig(raw), revision: hash(raw) };
  }
  pluginHibernationSettings() {
    const { disk, revision } = this.readRuntimeSettings();
    return { revision, ...hibernationFromRuntime(disk.plugin_runtime) };
  }
  setPluginHibernationSettings(revision: string, input: HibernationSettings) {
    return this.changeRuntimeSettings(revision, "插件休眠设置已保存", (disk) => {
      let settings: HibernationSettings;
      try {
        settings = normalizeHibernation(input);
      } catch (error) {
        throw new ModelConfigError((error as Error).message);
      }
      // 旧版严格检查 hibernation 的键：这里只写它认识的三个；单插件闲置时间与它平级存放，旧版会忽略。
      const runtime: Record<string, unknown> = disk.plugin_runtime && typeof disk.plugin_runtime === "object" && !Array.isArray(disk.plugin_runtime)
        ? { ...disk.plugin_runtime } : {};
      const stored = hibernationToRuntime(settings);
      runtime.hibernation = stored.hibernation;
      if (stored.idleMinutesByPlugin) runtime.idleMinutesByPlugin = stored.idleMinutesByPlugin;
      else delete runtime.idleMinutesByPlugin;
      disk.plugin_runtime = runtime;
    }).then(({ disk, revision }) => ({ revision, ...hibernationFromRuntime(disk.plugin_runtime) }));
  }
  /** 插件调用时长：全局 callTimeoutMs（重启宿主后生效）与单插件覆盖 callTimeouts（reload 该插件后生效）。 */
  pluginRuntimeSettings() {
    const { disk, revision } = this.readRuntimeSettings();
    return this.runtimeSettingsFrom(disk, revision);
  }
  private runtimeSettingsFrom(disk: any, revision: string) {
    const runtime = disk.plugin_runtime && typeof disk.plugin_runtime === "object" && !Array.isArray(disk.plugin_runtime)
      ? disk.plugin_runtime : {};
    const callTimeouts: Record<string, number> = {};
    if (runtime.callTimeouts && typeof runtime.callTimeouts === "object" && !Array.isArray(runtime.callTimeouts))
      for (const [id, value] of Object.entries(runtime.callTimeouts))
        if (validCallTimeoutId(id) && validCallTimeout(value)) callTimeouts[id] = value;
    return {
      revision,
      callTimeoutMs: validCallTimeout(runtime.callTimeoutMs) ? runtime.callTimeoutMs : defaultCallTimeoutMs,
      callTimeouts,
    };
  }
  setPluginRuntimeSettings(revision: string, input: { callTimeoutMs?: number; overrides?: Record<string, number | null> }) {
    return this.changeRuntimeSettings(revision, "插件调用时长设置已保存", (disk) => {
      const current = this.runtimeSettingsFrom(disk, revision);
      const callTimeoutMs = input.callTimeoutMs === undefined ? current.callTimeoutMs : input.callTimeoutMs;
      if (!validCallTimeout(callTimeoutMs)) throw new ModelConfigError("调用时长无效");
      const callTimeouts = { ...current.callTimeouts };
      for (const [id, value] of Object.entries(input.overrides ?? {})) {
        if (value === null) { delete callTimeouts[id]; continue; }
        if (!validCallTimeoutId(id) || !validCallTimeout(value)) throw new ModelConfigError("单个插件的调用时长无效：" + id);
        callTimeouts[id] = value;
      }
      const stored: Record<string, unknown> = {
        ...(disk.plugin_runtime && typeof disk.plugin_runtime === "object" && !Array.isArray(disk.plugin_runtime) ? disk.plugin_runtime : {}),
        callTimeoutMs,
      };
      if (Object.keys(callTimeouts).length) stored.callTimeouts = callTimeouts; else delete stored.callTimeouts;
      // 全是默认值且没有别的插件运行字段时，不把这段写进配置。
      if (callTimeoutMs === defaultCallTimeoutMs && !stored.callTimeouts && Object.keys(stored).length === 1) delete disk.plugin_runtime;
      else disk.plugin_runtime = stored;
    }).then(({ disk, revision }) => this.runtimeSettingsFrom(disk, revision));
  }
  private changeRuntimeSettings(revision: string, message: string, update: (disk: any) => void) {
    const task = this.queue.then(async () => {
      const raw = await readFile(this.file, "utf8");
      if (!revision || hash(raw) !== revision)
        throw new ModelConfigError("插件运行设置已变化，请刷新后重新编辑", 409);
      const disk = parseConfig(raw);
      update(disk);
      await this.persist(disk, revision, message);
      this.config.plugin_runtime = disk.plugin_runtime;
      return { disk, revision: this.revision };
    }).catch((error) => {
      if (error instanceof ModelConfigError) throw error;
      this.logger.error("插件运行设置保存失败", { error });
      throw new ModelConfigError("插件运行设置保存失败，请检查磁盘和配置文件权限。", 500);
    });
    this.queue = task.catch(() => {});
    return task;
  }
  setCacheOptimization(modelId: string, revision: string, enabled: boolean, baseline?: CacheCostBaseline) {
    const task = this.queue.then(async () => {
      const raw = await readFile(this.file, "utf8");
      if (!revision || revision !== this.revision || hash(raw) !== revision)
        throw new ModelConfigError("模型配置已变化，请重新检查缓存效果", 409);
      const disk = parseConfig(raw);
      const model = disk.models?.find((m: ModelDefinition) => m.id === modelId);
      if (!model) throw new ModelConfigError("请先保存这条对话模型配置");
      const provider = resolveModel(this.config, modelId);
      if (enabled && baseline) model.cache_cost_baseline = baseline;
      else delete model.cache_cost_baseline;
      if (enabled) model.cache_prefix_for = cacheConnectionKey(provider, model);
      else delete model.cache_prefix_for;
      return this.persist(disk, revision);
    });
    this.queue = task.catch(() => {});
    return task;
  }
  savePersona(input: any) {
    return this.persistPersona(input);
  }
  /** Remove the registration only. A prompt may be shared or supplied by the user. */
  deletePersona(input: any, beforeCommit: () => void) {
    const { id: target, revision, configRevision, confirmed } = input ?? {};
    const task = this.queue.then(async () => {
      const personaId = id(target, "人格 ID");
      if (confirmed !== true) throw new ModelConfigError("请先确认删除人格");
      const raw = await readFile(this.file, "utf8");
      const conflict = () => new ModelConfigError("配置或人格已更改，请重新读取后再确认删除", 409);
      if (configRevision !== this.revision || hash(raw) !== configRevision) throw conflict();
      const disk = parseConfig(raw);
      if (!Object.hasOwn(disk.personas ?? {}, personaId))
        throw new ModelConfigError("人格不存在", 404);
      if (Object.keys(disk.personas).length <= 1)
        throw new ModelConfigError("至少保留一个人格，请先新建并启用其他人格", 409);
      if (disk.channels?.web?.persona === personaId)
        throw new ModelConfigError("请先启用其他人格，再删除当前聊天人格", 409);
      for (const channel of Object.values<any>(disk.channels ?? {})) {
        if (channel?.persona === personaId ||
            Object.values<any>(channel?.accounts ?? {}).some(account => account?.persona === personaId))
          throw new ModelConfigError("仍有渠道指定了该人格，请先更换渠道的人格设置", 409);
      }
      const file = resolve(dirname(this.file), "..", disk.personas[personaId].file);
      if (hash(await readFile(file, "utf8")) !== revision) throw conflict();
      delete disk.personas[personaId];
      return this.persist(disk, configRevision, "人格配置已删除", beforeCommit);
    });
    this.queue = task.catch(() => {});
    return task;
  }
  /** Host-only. Pin the reviewed fields before waiting for other config writes. */
  async importPersona(
    input: { name: string; prompt: string; configRevision: string },
    guard: () => void,
  ) {
    const fields = ["name", "prompt", "configRevision"];
    if (!object(input) || typeof guard !== "function" ||
        Reflect.ownKeys(input).length !== fields.length || !fields.every(key => Object.hasOwn(input, key)))
      throw new ModelConfigError("人格导入只接受名称、正文和配置版本");
    const { name, prompt, configRevision } = input;
    // Unpaired surrogates would be replaced when encoding the reviewed prompt as UTF-8.
    if ([name, prompt].some(value => typeof value !== "string" || /[\ud800-\udfff]/u.test(value)))
      throw new ModelConfigError("人格名称或正文不是有效文本");
    return this.persistPersona({ name, prompt, configRevision }, guard);
  }
  private persistPersona(input: any, guard?: () => void) {
    const task = this.queue.then(async () => {
      guard?.();
      this.snapshot();
      const raw = await readFile(this.file, "utf8");
      const expected = input?.configRevision;
      const conflict = () =>
        new ModelConfigError(
          "配置或人格已在其他窗口修改，请重新读取后编辑",
          409,
        );
      if (expected !== this.revision || hash(raw) !== expected)
        throw conflict();
      if (
        typeof input.prompt !== "string" ||
        !input.prompt.trim() ||
        Buffer.byteLength(input.prompt) > 32768
      )
        throw new ModelConfigError("人格内容不能为空，且不能超过 32 KiB");
      if (input.activate !== undefined && typeof input.activate !== "boolean")
        throw new ModelConfigError("启用选项必须为布尔值");
      const disk = parseConfig(raw);
      disk.providers = structuredClone(this.source.providers);
      disk.models = structuredClone(this.source.models);
      disk.model_bindings = { ...this.source.bindings };
      disk.personas = structuredClone(this.source.personas);
      const creating = input.id === undefined;
      const personaId = creating
        ? `persona_${randomUUID().replaceAll("-", "")}`
        : id(input.id, "人格 ID");
      if (!creating && !Object.hasOwn(disk.personas ?? {}, personaId))
        throw new ModelConfigError("人格不存在");
      const name = text(input.name, "人格名称", 100);
      if (guard) {
        const comparable = (s: string) => s.trim().normalize("NFC").replace(/\s+/gu, " ");
        const key = comparable(name);
        if (Object.hasOwn(disk.personas, personaId)) throw conflict();
        if (Object.entries<any>(disk.personas).some(([id, p]) => comparable(p.name || id) === key))
          throw new ModelConfigError("已存在同名人格，请修改名称后再导入", 409);
      }
      const selected = input.model ?? null;
      if (selected !== null) resolveModel(this.config, selected);
      if (input.activate)
        resolveModel(this.config, selected ?? this.source.bindings.chat);
      const previous = disk.personas?.[personaId];
      const file = creating
        ? resolve(
            dirname(this.file),
            "..",
            disk.memory?.root ?? "memory",
            "personas",
            personaId + ".md",
          )
        : resolve(dirname(this.file), "..", previous.file);
      const original = creating ? null : await readFile(file, "utf8");
      if (!creating && hash(original!) !== input.revision) throw conflict();
      disk.personas ??= {};
      disk.personas[personaId] = {
        ...(previous ?? { file, permission: "ask" }),
        name,
        model: selected,
      };
      if (input.activate) disk.channels.web.persona = personaId;
      const content = JSON.stringify(disk, null, 2) + "\n";
      const temp = file + "." + randomUUID() + ".tmp";
      const configTemp = this.file + "." + randomUUID() + ".tmp";
      let promptWritten = false;
      try {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(temp, input.prompt, {
          encoding: "utf8",
          flag: "wx",
          mode: 0o600,
        });
        await writeFile(configTemp, content, {
          encoding: "utf8",
          flag: "wx",
          mode: 0o600,
        });
        if (hash(await readFile(this.file, "utf8")) !== expected)
          throw conflict();
        if (!creating && hash(await readFile(file, "utf8")) !== input.revision)
          throw conflict();
        guard?.();
        await rename(temp, file);
        promptWritten = true;
        if (hash(await readFile(this.file, "utf8")) !== expected)
          throw conflict();
        guard?.();
        await rename(configTemp, this.file);
      } catch (error) {
        // Roll back only our own prompt write if publishing configuration failed.
        if (
          promptWritten &&
          hash(await readFile(file, "utf8")) === hash(input.prompt)
        ) {
          if (creating) await unlink(file);
          else {
            await writeFile(temp, original!, "utf8");
            await rename(temp, file);
          }
        }
        throw error;
      } finally {
        await unlink(temp).catch(() => {});
        await unlink(configTemp).catch(() => {});
      }
      this.revision = hash(content);
      this.source = normalize(disk);
      this.apply();
      this.logger.info(creating ? "人格已创建" : "人格已保存", {
        persona: personaId,
        active: this.config.channels.web.persona === personaId,
      });
      return {
        config: this.snapshot(),
        persona: {
          id: personaId,
          name,
          model: selected,
          prompt: input.prompt,
          revision: hash(input.prompt),
        },
      };
    });
    this.queue = task.catch(() => {});
    return task;
  }
  private async write(input: any) {
    const expectedRevision = input?.revision;
    const raw = await readFile(this.file, "utf8");
    if (
      !input ||
      expectedRevision !== this.revision ||
      hash(raw) !== expectedRevision
    )
      throw new ModelConfigError(
        "配置已被其他窗口或外部编辑修改，请刷新后重新编辑",
        409,
      );
    if (
      !Array.isArray(input.providers) ||
      !Array.isArray(input.models) ||
      !object(input.bindings) ||
      !object(input.personaModels)
    )
      throw new ModelConfigError("缺少提供商、模型、用途绑定或人格绑定配置");
    if (input.providers.length > 100 || input.models.length > 500)
      throw new ModelConfigError("提供商或模型数量过多");
    const disk = parseConfig(raw);
    const previous = normalize(disk);
    const providerIds = new Set<string>();
    const providers: ProviderConfig[] = input.providers.map((p: any) => {
      const old = previous.providers.find((o) => o.id === p?.id);
      const provider = readProvider(p, old);
      if (providerIds.has(provider.id))
        throw new ModelConfigError("提供商 ID 不能重复");
      providerIds.add(provider.id);
      return provider;
    });
    const modelIds = new Set<string>();
    const models: ModelDefinition[] = input.models.map((m: any) => {
      const previousModel = previous.models.find((old) => old.id === m?.id);
      const model = readModel(m, false, false, previousModel);
      if (modelIds.has(model.id))
        throw new ModelConfigError("模型 ID 不能重复");
      modelIds.add(model.id);
      if (!providerIds.has(model.provider))
        throw new ModelConfigError(
          "模型引用的提供商不存在；请先移除其模型再删除提供商",
        );
      const provider = providers.find((p) => p.id === model.provider)!;
      if (previousModel?.cache_prefix_for && previousModel.cache_prefix_for === cacheConnectionKey(provider, model)) {
        model.cache_prefix_for = previousModel.cache_prefix_for;
        if (provider.enabled && model.enabled && previousModel.cache_cost_baseline)
          model.cache_cost_baseline = previousModel.cache_cost_baseline;
      }
      const error = modelConfigurationError(model, provider);
      if (error) {
        const old = previous.models.find((m) => m.id === model.id);
        const oldProvider = previous.providers.find(
          (p) => p.id === old?.provider,
        );
        const unchanged =
          old &&
          oldProvider &&
          modelConfigurationError(old, oldProvider) &&
          isDeepStrictEqual(modelRecord(old), modelRecord(model)) &&
          oldProvider.protocol === provider.protocol &&
          baseURL(oldProvider.base_url) === provider.base_url;
        if (!unchanged) throw new ModelConfigError(error);
      }
      const cacheError = claudeCustomCacheControlError(model, provider);
      if (cacheError) {
        const old = previous.models.find((m) => m.id === model.id);
        const oldProvider = previous.providers.find(
          (p) => p.id === old?.provider,
        );
        const unchanged =
          old &&
          oldProvider &&
          claudeCustomCacheControlError(old, oldProvider) &&
          isDeepStrictEqual(modelRecord(old), modelRecord(model)) &&
          oldProvider.protocol === provider.protocol &&
          baseURL(oldProvider.base_url) === provider.base_url;
        if (!unchanged) throw new ModelConfigError(cacheError);
      }
      return model;
    });
    const validateBinding = (
      selected: unknown,
      type: ModelType,
    ): string | null => {
      if (selected === null) return null;
      if (typeof selected !== "string")
        throw new ModelConfigError("每项模型用途需明确选择模型或留空");
      const model = models.find((m) => m.id === selected);
      const provider = providers.find((p) => p.id === model?.provider);
      if (
        !model ||
        model.type !== type ||
        !model.enabled ||
        !provider?.enabled ||
        (type === "chat" && provider.protocol !== "openai-compatible") ||
        modelConfigurationError(model, provider)
      )
        throw new ModelConfigError(
          "绑定的模型必须存在、用途匹配，且模型和提供商均已启用；请先调整用途或人格绑定",
        );
      return selected;
    };
    const bindings = Object.fromEntries(
      MODEL_ROLES.map((role) => [
        role,
        validateBinding(input.bindings[role], role),
      ]),
    );
    const personas = disk.personas ?? {};
    for (const name of Object.keys(input.personaModels))
      if (!Object.hasOwn(personas, name))
        throw new ModelConfigError("人格绑定引用了不存在的人格");
    for (const [name, p] of Object.entries<any>(personas)) {
      if (!Object.hasOwn(input.personaModels, name))
        throw new ModelConfigError("缺少人格模型绑定");
      p.model = validateBinding(input.personaModels[name], "chat");
      if (input.personaNames && Object.hasOwn(input.personaNames, name))
        p.name = text(input.personaNames[name], "人格名称", 100);
    }
    if (input.activePersona !== undefined) {
      if (
        typeof input.activePersona !== "string" ||
        !Object.hasOwn(personas, input.activePersona)
      )
        throw new ModelConfigError("当前人格必须选择已存在的人格");
      disk.channels ??= {};
      disk.channels.web ??= {};
      disk.channels.web.persona = input.activePersona;
    }
    this.protectKeys(providers);
    const next = {
      ...disk,
      timezone: timezone(input.timezone === undefined ? disk.timezone : input.timezone),
      providers,
      models,
      model_bindings: bindings,
      personas,
    };
    return this.persist(next, expectedRevision);
  }
  private async persist(next: any, expectedRevision: string, logMessage = "模型配置已保存", beforeCommit?: () => void) {
    const content = JSON.stringify(next, null, 2) + "\n";
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, content, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      if (hash(await readFile(this.file, "utf8")) !== expectedRevision)
        throw new ModelConfigError(
          "保存期间配置已被外部修改，请刷新后重试",
          409,
        );
      beforeCommit?.();
      await rename(temporary, this.file);
    } finally {
      await unlink(temporary).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "ENOENT")
          this.logger.warn("模型配置临时文件清理失败", { code: e.code });
      });
    }
    this.revision = hash(content);
    this.source = normalize(next);
    this.apply();
    this.logger.info(logMessage, {
      providers: this.source.providers.length,
      models: this.source.models.length,
    });
    return this.snapshot();
  }
  private provider(providerId: string): ProviderConfig {
    const provider = this.config.providers.find(
      (p: ProviderConfig) => p.id === providerId,
    );
    if (!provider || !provider.enabled)
      throw new ModelConfigError("提供商不存在或已停用");
    if (!validProtocol(provider.protocol))
      throw new ModelConfigError("提供商协议标识无效");
    return provider;
  }
  private async request(
    provider: ProviderConfig,
    endpoint: string,
    payload?: unknown,
    signal?: AbortSignal,
  ) {
    const run = () => withModelResponse(provider, endpoint, payload, async (response, trace) => {
      const chunks: Uint8Array[] = [];
      const limit = 2 * 1024 * 1024;
      let size = 0, complete = false, truncated = false;
      try {
        const reader = response.body?.getReader();
        if (!reader) throw Error();
        while (true) {
          const { done, value } = await reader.read();
          if (done) { complete = true; break; }
          size += value.length;
          if (size > limit) {
            truncated = true;
            if (trace) chunks.push(value.subarray(0, Math.max(0, limit - (size - value.length))));
            await reader.cancel();
            throw Error();
          }
          chunks.push(value);
        }
        const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        trace?.emit("response.chunk", { raw: data });
        if (data?.usage) trace?.emit("request.usage", { usage: data.usage, mode: "snapshot", stage: "final" });
        trace?.finish({ response: data });
        return data;
      } catch {
        trace?.emit("response.chunk", { phase: "json_error", raw: Buffer.concat(chunks).toString("utf8"),
          observed_bytes: size, limit_bytes: limit, complete, truncated });
        trace?.finish({ response_complete: complete, response_truncated: truncated });
        throw new ModelConfigError("模型服务返回了无效或过大的 JSON 响应", 502);
      }
    }, signal, this.diagnostics);
    return this.diagnostics?.enabled ? this.diagnostics.run({ purpose: endpoint.includes("/models") ? "model_metadata"
      : endpoint.includes("embeddings") || endpoint.includes("embedding") ? "embedding_test" : "model_test" }, run) : run();
  }
  async listModels(providerId: string, signal?: AbortSignal) {
    const provider = this.provider(providerId);
    return this.fetchModels(provider, signal);
  }
  async listDraftModels(input: any) {
    if (!object(input?.provider))
      throw new ModelConfigError("请提供服务连接设置");
    this.protectKeys([input.provider]);
    this.snapshot();
    const old = this.source.providers.find(
      (p: ProviderConfig) => p.id === input.provider.id,
    );
    const provider = readProvider(input.provider, old, true);
    this.protectKeys([provider]);
    return this.fetchModels(provider);
  }
  private async fetchModels(provider: ProviderConfig, signal?: AbortSignal) {
    if (provider.protocol === "dashscope") return this.fetchDashScopeModels(provider, signal);
    if (provider.protocol !== "openai-compatible")
      throw new ModelConfigError(
        "此协议不提供核心兼容模型列表，请手动填写模型标识，或使用 OpenAI 兼容地址",
      );
    const data = await this.request(provider, "/models", undefined, signal);
    if (!Array.isArray(data.data))
      throw new ModelConfigError("模型服务未返回兼容的模型列表", 502);
    return {
      details: data.data
        .filter((m: any) => typeof m?.id === "string" && m.id.length <= 300)
        .map((m: any) => ({
          id: m.id,
          context_window: modelContextMetadata(m),
        })),
      models: [
        ...new Set<string>(
          data.data
            .filter((m: any) => typeof m?.id === "string" && m.id.length <= 300)
            .map((m: any) => m.id),
        ),
      ].sort(),
    };
  }
  private async fetchDashScopeModels(provider: ProviderConfig, signal?: AbortSignal) {
    // Native DashScope is currently a text-embedding connection. Never import chat models here.
    const lifetime = AbortSignal.timeout(timeoutSeconds(provider.timeout_seconds) * 1000);
    const combined = signal ? AbortSignal.any([signal, lifetime]) : lifetime;
    const details = new Map<string, { id: string; context_window: number | null }>();
    const pages = new Set<string>();
    let received = 0;
    for (let page = 1; page <= 50; page++) {
      combined.throwIfAborted();
      const query = new URLSearchParams({ capabilities: "TR", page_no: String(page), page_size: "100" });
      const data = await this.request(provider, "/models?" + query, undefined, combined);
      const output = data?.output;
      if (data?.success === false || !Array.isArray(output?.models) || !Number.isSafeInteger(output.total) || output.total < 0)
        throw new ModelConfigError("百炼未返回有效的原生模型列表，请核对 API 地址及访问权限，也可自定义添加模型", 502);
      if (output.total > 5000 || received + output.models.length > 5000)
        throw new ModelConfigError("百炼模型列表超过读取上限，请自定义添加所需模型", 502);
      if (output.page_no !== undefined && output.page_no !== page)
        throw new ModelConfigError("百炼返回的模型列表页码不匹配，请稍后重试", 502);
      const signature = JSON.stringify(output.models.map((model: any) => model?.model));
      if (pages.has(signature) || (!output.models.length && received < output.total))
        throw new ModelConfigError("百炼模型列表分页未完整返回，请稍后重试", 502);
      pages.add(signature);
      for (const model of output.models) {
        if (typeof model?.model !== "string" || !model.model.trim() || model.model.length > 300) continue;
        if (Array.isArray(model.capabilities) && !model.capabilities.includes("TR")) continue;
        details.set(model.model, { id: model.model,
          context_window: modelContextMetadata(model) });
      }
      received += output.models.length;
      if (received >= output.total) return { details: [...details.values()], models: [...details.keys()].sort() };
    }
    throw new ModelConfigError("百炼模型列表分页超过读取上限，请自定义添加所需模型", 502);
  }
  async testModel(modelId: string, detectDimensions = false) {
    if (typeof detectDimensions !== "boolean")
      throw new ModelConfigError("detectDimensions 必须是布尔值");
    const model: ModelDefinition | undefined = this.config.models.find(
      (m: ModelDefinition) => m.id === modelId,
    );
    if (!model || !model.enabled)
      throw new ModelConfigError("模型不存在或已停用");
    const provider = this.provider(model.provider);
    return this.testDefinition(provider, model, detectDimensions);
  }
  async probeDraft(input: any) {
    if (!object(input) || !object(input.provider) || !object(input.model))
      throw new ModelConfigError("请提供当前表单的提供商与模型配置");
    if (
      input.detectDimensions !== undefined &&
      typeof input.detectDimensions !== "boolean"
    )
      throw new ModelConfigError("detectDimensions 必须是布尔值");
    this.protectKeys([input.provider]);
    this.snapshot();
    const old = this.source.providers.find(
      (p: ProviderConfig) => p.id === input.provider.id,
    );
    const provider = readProvider(input.provider, old, true);
    this.protectKeys([provider]);
    const model = readModel(
      { ...input.model, provider: provider.id },
      true,
      input.detectDimensions === true,
    );
    return this.testDefinition(
      provider,
      model,
      input.detectDimensions === true,
    );
  }
  async probeCompatibility(input: any, signal?: AbortSignal) {
    if (!object(input) || !object(input.provider) || !object(input.model))
      throw new ModelConfigError("请提供当前表单的提供商与模型配置");
    if (this.compatibilityRunning)
      throw new ModelConfigError("已有兼容检测正在运行，请等待完成后再试", 409);
    if (input.assistantModelId !== undefined && typeof input.assistantModelId !== "string")
      throw new ModelConfigError("辅助模型需选择已配置的对话模型，或使用被测模型自身");
    this.protectKeys([input.provider]);
    this.snapshot();
    const old = this.source.providers.find((p: ProviderConfig) => p.id === input.provider.id);
    const provider = readProvider(input.provider, old, true);
    this.protectKeys([provider]);
    const model = readModel({ ...input.model, provider: provider.id }, true);
    if (!provider.enabled || !model.enabled || model.type !== "chat" || provider.protocol !== "openai-compatible")
      throw new ModelConfigError("兼容检测仅支持已启用的 OpenAI 兼容对话模型");
    const error = modelConfigurationError(model, provider);
    if (error) throw new ModelConfigError(error);
    const cacheError = claudeCustomCacheControlError(model, provider);
    if (cacheError) throw new ModelConfigError(cacheError);
    // Diagnostic requests must prove the mapping works without the empty-field fallback.
    const target = { ...provider, model: model.model, parameters: model.parameters, reasoning_language: model.reasoning_language };
    const assistant = input.assistantModelId
      ? resolveModel(this.config, input.assistantModelId) : target;
    this.compatibilityRunning = true;
    try {
      const { probeModelCompatibility } = await import("./model-compatibility-probe.ts");
      return await probeModelCompatibility({ target, assistant, logger: this.logger, diagnostics: this.diagnostics, signal });
    } finally { this.compatibilityRunning = false; }
  }
  private async testDefinition(
    provider: ProviderConfig,
    model: ModelDefinition,
    detectDimensions: boolean,
  ) {
    if (!provider.enabled || !model.enabled)
      throw new ModelConfigError("提供商和模型必须启用后才能测试");
    if (!["openai-compatible", "dashscope"].includes(provider.protocol))
      throw new ModelConfigError("此协议由相应插件调用和测试，主干仅保存连接配置");
    const error = modelConfigurationError(model, provider);
    if (error) throw new ModelConfigError(error);
    const expected = detectDimensions
      ? null
      : expectedDimensions(model.dimensions, model.type);
    const start = Date.now();
    const parameters = validateModelParameters(model.parameters);
    const cacheError = claudeCustomCacheControlError(
      { type: model.type, model: model.model, parameters },
      provider,
    );
    if (cacheError) throw new ModelConfigError(cacheError);
    if (model.type === "chat") {
      const data = await this.request(provider, "/chat/completions", {
        ...parameters,
        model: model.model,
        messages: reasoningLanguageMessages([{ role: "user", content: "Reply with OK." }], model.reasoning_language),
        stream: false,
      });
      if (!Array.isArray(data.choices) || !data.choices[0]?.message)
        throw new ModelConfigError("服务未返回兼容的对话结果", 502);
      this.logger.info("对话模型测试通过", { model: model.id });
      return {
        ok: true,
        message: "对话模型连接成功",
        latency_ms: Date.now() - start,
      };
    }
    if (model.type === "embedding") {
      const native = provider.protocol === "dashscope";
      const data = await this.request(
        provider,
        native
          ? "/services/embeddings/text-embedding/text-embedding"
          : "/embeddings",
        native
          ? {
              model: model.model,
              input: { texts: ["WhaleLife connection test"] },
              parameters,
            }
          : {
              ...parameters,
              encoding_format: "float",
              model: model.model,
              input: "WhaleLife connection test",
            },
      );
      const vector = native
        ? data.output?.embeddings?.[0]?.embedding
        : data.data?.[0]?.embedding;
      if (
        !Array.isArray(vector) ||
        !vector.length ||
        !vector.every((v: any) => typeof v === "number" && Number.isFinite(v))
      )
        throw new ModelConfigError("服务未返回有效的向量结果", 502);
      if (expected !== null && vector.length !== expected)
        throw new ModelConfigError(
          `向量维度不匹配：配置预期 ${expected}，服务实际返回 ${vector.length}；请检测维度后更新配置`,
          502,
        );
      this.logger.info("向量模型测试通过", {
        model: model.id,
        dimensions: vector.length,
      });
      return {
        ok: true,
        message: "向量模型连接成功",
        latency_ms: Date.now() - start,
        dimensions: vector.length,
      };
    }
    throw new ModelConfigError(
      "该用途配置已支持保存；当前连通测试支持对话和向量模型",
    );
  }
}
