/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// 主干出网代理：默认关闭。开启后，本模块把代理分发器挂到所有 fetch 上；
// 关闭时行为与改动前完全一致，也不读取环境变量里的代理。
import { isIP } from "node:net";
import { ProxyAgent } from "undici";

export interface NetworkProxySettings { enabled?: unknown; url?: unknown; no_proxy?: unknown }
export interface ProxySummary { enabled: boolean; source: "settings" | "env" | null; url: string; noProxy: string[] }
export interface NetworkProxyTest { ok: boolean; url: string; status?: number; ms: number; mode: "proxy" | "direct"; proxy: string; error?: string }

let agent: ProxyAgent | undefined;
let state: { url: string; source: "settings" | "env"; noProxy: string[] } | undefined;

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

interface ProxyPlan { state?: { url: string; source: "settings" | "env"; noProxy: string[] }; agent?: ProxyAgent }

export const proxyAddressError = "代理地址仅支持 HTTP 主机及端口，不可包含凭据、路径、查询参数或片段";
const missingAddress = () => Error("请填写有效的 HTTP 代理地址，例如 http://127.0.0.1:7890（留空则使用环境变量 HTTPS_PROXY / HTTP_PROXY）");

/** 计算一份设置对应的代理：开关关闭时直接返回空计划，不读取环境变量。 */
function planNetworkProxy(settings: NetworkProxySettings | undefined, env: NodeJS.ProcessEnv): ProxyPlan {
  if (settings?.enabled !== true) return {};
  const raw = typeof settings.url === "string" ? settings.url.trim() : "";
  const configured = normalizeProxyURL(raw);
  if (raw && !configured) throw Error(proxyAddressError);
  // 地址留空时使用环境变量；这是用户显式打开开关后的选择。
  const chosen = configured || envURL(env);
  if (!chosen) throw missingAddress();
  return {
    state: { url: chosen, source: configured ? "settings" : "env",
      noProxy: parseNoProxy(configured ? settings.no_proxy : envNoProxy(env)) },
    agent: new ProxyAgent({ uri: chosen, proxyTunnel: true }),
  };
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

export function summary(): ProxySummary {
  return state
    ? { enabled: true, source: state.source, url: redactProxyURL(state.url), noProxy: [...state.noProxy] }
    : { enabled: false, source: null, url: "", noProxy: [] };
}

export function dispatcherFor(input: string | URL) {
  if (!state || !agent) return;
  const url = typeof input === "string" ? new URL(input) : input;
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return bypassProxy(url.hostname, port, state.noProxy) ? undefined : agent;
}

export type NetworkFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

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
  console.warn(`出网代理连接失败（${redactProxyURL(proxy)}，${code}），本请求改直连：${new URL(input).host}`);
}

/** 所有主干出网请求的统一入口：开启代理时附带分发器，否则与直接 fetch 等价。
 *  代理走不通（代理程序没在听、端口变了、被拒）时回退直连再试一次：设置优先，不行才回退。
 *  只重放无请求体的 GET/HEAD。模型 POST 可能已经执行，不能因连接断开再发一次。 */
export async function networkFetch(input: string | URL, init: RequestInit = {}) {
  const dispatcher = dispatcherFor(input);
  if (!dispatcher) return fetch(input, init);
  const proxy = state?.url ?? "";
  const url = String(input);
  const options = { ...init };
  try {
    return await fetch(url, { ...options, dispatcher } as RequestInit);
  } catch (error) {
    if (options.signal?.aborted || options.body != null || !/^(GET|HEAD)$/i.test(options.method ?? "GET") ||
        !(error instanceof TypeError) || error.message !== "fetch failed") throw error;
    // Node 也将请求校验、重定向、证书等错误包装为 TypeError。
    const code = (error.cause as { code?: string } | undefined)?.code;
    if (error.cause !== undefined && (!code || !connectionErrors.has(code))) throw error;
    noticeDirectFallback(url, proxy, code ?? "连接失败");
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
