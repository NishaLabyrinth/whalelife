/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// 主干出网代理：默认关闭。开启后，本模块把代理分发器挂到所有 fetch 上；
// 关闭时行为与改动前完全一致，也不读取环境变量里的代理。
import { isIP } from "node:net";
import { ProxyAgent } from "undici";

export interface NetworkProxySettings { enabled?: unknown; url?: unknown; no_proxy?: unknown; direct_fallback?: unknown }
export interface ProxySummary { enabled: boolean; source: "settings" | "env" | null; url: string; noProxy: string[]; directFallback: boolean }
export interface NetworkProxyTest { ok: boolean; url: string; status?: number; ms: number; mode: "proxy" | "direct"; proxy: string; error?: string }

let agent: ProxyAgent | undefined;
let state: { url: string; source: "settings" | "env"; noProxy: string[]; directFallback: boolean } | undefined;

const maxURLLength = 512;
const scheme = /^[a-z][a-z0-9+.-]*:\/\//i;
const isLoopback = (host: string) => host === "localhost" || host === "::1" || (isIP(host) === 4 && host.startsWith("127."));

/** 展示用：带认证信息的代理地址隐去用户名与密码，避免写进日志或接口返回。 */
export function redactProxyURL(value: string): string {
  if (!value) return "";
  try {
    const parsed = new URL(value);
    if (!parsed.username && !parsed.password) return value;
    return parsed.protocol + "//***@" + parsed.host;
  } catch {
    return "";
  }
}

/** 规范化代理地址：允许省略协议；只接受 undici 能隧道的 HTTP 代理，且不允许携带凭据。 */
export function normalizeProxyURL(value: unknown): string {
  if (typeof value !== "string") return "";
  let text = value.trim();
  if (!text || text.length > maxURLLength) return "";
  if (!scheme.test(text)) text = "http://" + text;
  let parsed: URL;
  try { parsed = new URL(text); } catch { return ""; }
  // 与模型连接的代理限制一致：地址里不能带用户名、密码、路径、查询参数或片段。
  if (parsed.protocol !== "http:" || !parsed.hostname || parsed.username || parsed.password ||
      parsed.search || parsed.hash) return "";
  if (parsed.pathname !== "" && parsed.pathname !== "/") return "";
  return parsed.protocol + "//" + parsed.host;
}

export function parseNoProxy(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return value.split(",").map(item => item.trim().toLowerCase()).filter(item => item && item.length <= 255);
}

/** NO_PROXY 规则：*、精确主机、.后缀 或 *.后缀，可选 :端口；回环地址始终直连。 */
export function bypassProxy(hostname: string, port: string, rules: readonly string[]) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (isLoopback(host)) return true;
  return rules.some(rule => {
    if (rule === "*") return true;
    let pattern = rule, rulePort = "";
    const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(rule);
    if (bracketed) { pattern = bracketed[1]; rulePort = bracketed[2] ?? ""; }
    else {
      const colon = rule.lastIndexOf(":");
      if (colon > 0 && rule.indexOf(":") === colon && /^\d+$/.test(rule.slice(colon + 1))) {
        pattern = rule.slice(0, colon); rulePort = rule.slice(colon + 1);
      }
    }
    if (rulePort && rulePort !== port) return false;
    pattern = pattern.replace(/^\*?\./, "");
    if (!pattern) return false;
    return host === pattern || host.endsWith("." + pattern);
  });
}

const envURL = (env: NodeJS.ProcessEnv) => normalizeProxyURL(env.HTTPS_PROXY ?? env.https_proxy ?? env.HTTP_PROXY ?? env.http_proxy);
const envNoProxy = (env: NodeJS.ProcessEnv) => env.NO_PROXY ?? env.no_proxy;

interface ProxyState { url: string; source: "settings" | "env"; noProxy: string[]; directFallback: boolean }
interface ProxyPlan { state?: ProxyState; agent?: ProxyAgent }

export const proxyAddressError = "代理地址仅支持 HTTP 主机及端口，不可包含凭据、路径、查询参数或片段";
const missingAddress = () => Error("请填写有效的 HTTP 代理地址，例如 http://127.0.0.1:7890（留空则使用环境变量 HTTPS_PROXY / HTTP_PROXY）");

/** 计算一份设置解析出的代理状态：开关关闭时返回空，不读取环境变量；不建连接，可与运行值比较。 */
function planProxyState(settings: NetworkProxySettings | undefined, env: NodeJS.ProcessEnv): ProxyState | undefined {
  if (settings?.enabled !== true) return undefined;
  const raw = typeof settings.url === "string" ? settings.url.trim() : "";
  const configured = normalizeProxyURL(raw);
  if (raw && !configured) throw Error(proxyAddressError);
  // 地址留空时使用环境变量；这是用户显式打开开关后的选择。
  const chosen = configured || envURL(env);
  if (!chosen) throw missingAddress();
  return { url: chosen, source: configured ? "settings" : "env",
    noProxy: parseNoProxy(configured ? settings.no_proxy : envNoProxy(env)),
    // 独立的回退开关：只有用户显式打开，公开下载才被允许在代理连不上时改直连一次。
    directFallback: settings.direct_fallback === true };
}

/** 计算一份设置对应的代理：开关关闭时直接返回空计划，不读取环境变量。 */
function planNetworkProxy(settings: NetworkProxySettings | undefined, env: NodeJS.ProcessEnv): ProxyPlan {
  const next = planProxyState(settings, env);
  if (!next) return {};
  return { state: next, agent: new ProxyAgent({ uri: next.url, proxyTunnel: true }) };
}

/** 这份设置能否成立（解析得出来），以及是否与当前运行值不同——用于保存时判断要不要重建分发器：
 *  磁盘上的值与输入一致时，运行值仍可能不同（配置在进程运行期间被外部改过，之后控制台又保存了同样的值）。
 *  解析不出来的设置不算「需要应用」，交给调用方原来的校验去报错。 */
export function networkProxyNeedsApply(settings: NetworkProxySettings | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  let next: ProxyState | undefined;
  try { next = planProxyState(settings, env); } catch {
    // 解析不出来的设置没法整体应用，交给调用方原来的校验去报错；但直连回退是独立的一项：
    // 运行中还开着、设置里已明确关掉时也算「需要处理」，否则会回「已保存」后继续直连。
    return state?.directFallback === true && settings?.direct_fallback !== true;
  }
  if (!next) return state !== undefined;
  return !(state !== undefined && state.url === next.url && state.source === next.source &&
    state.directFallback === next.directFallback && state.noProxy.length === next.noProxy.length &&
    state.noProxy.every((rule, index) => rule === next.noProxy[index]));
}

/** 试建代理并立即释放；保存设置前调用，创建失败直接抛出。 */
export function validateNetworkProxy(settings: NetworkProxySettings | undefined, env: NodeJS.ProcessEnv = process.env): void {
  planNetworkProxy(settings, env).agent?.destroy().catch(() => {});
}

/** 应用代理设置并重建分发器；只有新代理创建成功才替换旧连接，失败时保留原设置。 */
export function configureNetworkProxy(settings: NetworkProxySettings | undefined, env: NodeJS.ProcessEnv = process.env): ProxySummary {
  const next = planNetworkProxy(settings, env);
  const previous = agent;
  agent = next.agent;
  state = next.state;
  // 旧分发器停止接收新请求，等已交给调用方的响应流结束再释放连接。
  previous?.close().catch(() => previous.destroy()).catch(() => {});
  return summary();
}

/** 只改运行中的直连回退开关，地址与 NO_PROXY 不动；设置整体应用不了时，用户明确关掉的这一项仍要生效。 */
export function setRunningDirectFallback(value: boolean): boolean {
  if (!state || state.directFallback === value) return false;
  state.directFallback = value;
  return true;
}

export function summary(): ProxySummary {
  return state
    ? { enabled: true, source: state.source, url: redactProxyURL(state.url), noProxy: [...state.noProxy],
        directFallback: state.directFallback }
    : { enabled: false, source: null, url: "", noProxy: [], directFallback: false };
}

export function dispatcherFor(input: string | URL) {
  if (!state || !agent) return;
  const url = typeof input === "string" ? new URL(input) : input;
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return bypassProxy(url.hostname, port, state.noProxy) ? undefined : agent;
}

export type NetworkFetch = (input: string | URL, init?: RequestInit, purpose?: NetworkPurpose) => Promise<Response>;
/** 调用用途：只有明确标为公开下载的请求才有资格在代理连不上时回退直连。 */
export type NetworkPurpose = "public-download";

const connectionErrors = new Set([
  "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "ETIMEDOUT",
  "ENOTFOUND", "EAI_AGAIN", "EPIPE", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET",
]);
let fallbackNoticeAt = 0;

/** 代理在连接层失败时提示一次（一分钟内不重复刷）；只写主机名，不带地址里的凭据。 */
function noticeDirectFallback(input: string, proxy: string, code: string) {
  const now = Date.now();
  if (now - fallbackNoticeAt < 60_000) return;
  fallbackNoticeAt = now;
  console.warn(`出网代理连接失败（${redactProxyURL(proxy)}，${code}），本次公开下载改直连：${new URL(input).host}`);
}

/** 只有带明确连接类错误码的 fetch failed 才算「代理连不上」；原因不明（没有 cause、不是连接类代码）一律保留原错误。 */
function connectionFailureCode(error: unknown): string | undefined {
  if (!(error instanceof TypeError) || error.message !== "fetch failed") return undefined;
  const seen = new Set<unknown>();
  const scan = (cause: unknown, depth: number): string | undefined => {
    if (!cause || typeof cause !== "object" || depth > 3 || seen.has(cause)) return undefined;
    seen.add(cause);
    const record = cause as { code?: unknown; errors?: unknown; cause?: unknown };
    if (typeof record.code === "string" && record.code) return connectionErrors.has(record.code) ? record.code : undefined;
    if (Array.isArray(record.errors)) {
      for (const item of record.errors) { const hit = scan(item, depth + 1); if (hit) return hit; }
    }
    return scan(record.cause, depth + 1);
  };
  return scan(error.cause, 0);
}

/** 允许回退的条件：用户显式打开 direct_fallback、调用方标明用途是公开下载、无请求体的 GET/HEAD、未取消。 */
function canFallbackDirect(error: unknown, url: string, init: RequestInit, purpose?: NetworkPurpose) {
  if (state?.directFallback !== true || purpose !== "public-download") return undefined;
  if (init.signal?.aborted || init.body != null || !/^(GET|HEAD)$/i.test(init.method ?? "GET")) return undefined;
  const target = new URL(url);
  if (target.username || target.password || init.credentials === "include") return undefined;
  // 只允许公开附件下载使用的协商头，避免误标的请求把自定义令牌等带出代理。
  for (const name of new Headers(init.headers).keys())
    if (name !== "accept" && name !== "accept-encoding") return undefined;
  return connectionFailureCode(error);
}

/** 所有主干出网请求的统一入口：开启代理时附带分发器，否则与直接 fetch 等价。
 *  直连回退是单独的开关（默认关闭）：只有 direct_fallback 打开、且调用方标明是公开下载时，
 *  代理连接失败才改直连再试一次。模型请求、带凭据的请求和普通读取始终按代理设置走，
 *  原因不明的失败也不回退。 */
export async function networkFetch(input: string | URL, init: RequestInit = {}, purpose?: NetworkPurpose) {
  const dispatcher = dispatcherFor(input);
  if (!dispatcher) return fetch(input, init);
  const proxy = state?.url ?? "";
  const url = String(input);
  const options = { ...init };
  // 固定两次发送使用的请求头，避免等待代理时调用方修改鉴权信息。
  if (purpose === "public-download" && init.headers) options.headers = new Headers(init.headers);
  try {
    return await fetch(url, { ...options, dispatcher } as RequestInit);
  } catch (error) {
    // 新配置只能授权新请求。旧分发器的响应仍可正常读完。
    if (dispatcher !== agent) throw error;
    const code = canFallbackDirect(error, url, options, purpose);
    if (!code) throw error;
    noticeDirectFallback(url, proxy, code);
    return fetch(url, options);
  }
}

/** 连接测试：按目标地址实际使用的路线回报，可传入尚未保存的候选设置。 */
export async function testProxyConnection(target = "https://github.com", timeoutMs = 15_000,
  candidate?: NetworkProxySettings, env: NodeJS.ProcessEnv = process.env): Promise<NetworkProxyTest> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  let testState = state;
  let testAgent = agent;
  let owned: ProxyAgent | undefined;
  if (candidate !== undefined) {
    try {
      const plan = planNetworkProxy(candidate, env);
      testState = plan.state;
      testAgent = plan.agent;
      owned = plan.agent;
    } catch (error: any) {
      return { ok: false, url: target, ms: elapsed(), mode: "direct", proxy: "",
        error: String(error?.message ?? error).slice(0, 200) };
    }
  }
  let mode: NetworkProxyTest["mode"] = "direct", proxy = "";
  try {
    let route: ProxyAgent | undefined;
    if (testState && testAgent) {
      const url = new URL(target);
      const port = url.port || (url.protocol === "https:" ? "443" : "80");
      if (!bypassProxy(url.hostname, port, testState.noProxy)) {
        route = testAgent;
        mode = "proxy";
        proxy = redactProxyURL(testState.url);
      }
    }
    const response = await fetch(target, { method: "HEAD", redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs), ...(route ? { dispatcher: route } : {}) } as RequestInit);
    await response.body?.cancel();
    return { ok: response.status > 0 && response.status < 500, url: target, status: response.status,
      ms: elapsed(), mode, proxy };
  } catch (error: any) {
    const message = error?.name === "TimeoutError" ? "连接超时" : String(error?.message ?? error).slice(0, 200);
    return { ok: false, url: target, ms: elapsed(), mode, proxy, error: message };
  } finally {
    owned?.destroy().catch(() => {});
  }
}
