/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { createServer, type IncomingMessage, type RequestListener } from "node:http";
import type { Duplex } from "node:stream";
import { clock, timezone } from "./time.ts";
import { mkdir, open, readFile, realpath, rm } from "node:fs/promises";
import { resolve as resolvePath, relative as relativePath, sep as pathSep } from "node:path";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { Channels, type ChannelDeliveryRef } from "./channels.ts";
import { TurnInput } from "./turn-input.ts";
import { conversationRows } from "./channel-history.ts";
import { toolContentSnapshot } from "./tool-content.ts";
import { PluginWebRegistry } from "./plugin-web.ts";
import { PersonaTransfers, TransferError } from "./persona-transfer.ts";
import { WebClientDisconnectedError } from "./web-errors.ts";
import { OfficialPlugins } from "./official-plugins.ts";
import { CommunityPackages, installedCommunityPackages, type ReviewedCommunityEntry } from "./community-packages.ts";
import { readPublishedCommunityReviews } from "./community-reviews.ts";
import { validPluginId } from "./plugin-state.ts";
import { normalizeHibernation } from "./plugin-hibernation.ts";
import { PluginUpdates } from "./plugin-updates.ts";
import { Marketplace } from "./marketplace.ts";
import { MarketplacePackages } from "./marketplace-packages.ts";
import { officialUpdateEntries, readOfficialUpdateEntries } from "./official-update-registry.ts";
import { HostUpdates } from "./host-updates.ts";
import { CacheDiagnostics } from "./cache-diagnostics.ts";
import { ConsoleAccess } from "./console-access.ts";
import { configureNetworkProxy, networkFetch, networkProxyNeedsApply, normalizeProxyURL, proxyAddressError, setRunningDirectFallback, summary as networkProxySummary, testProxyConnection, validateNetworkProxy } from "./network-proxy.ts";
import { configureDownloadSources, normalizeDownloadSettings } from "./download-sources.ts";
import { callTimeoutBounds, defaultCallTimeoutMs, validCallTimeout, validCallTimeoutId } from "./plugin-process.ts";
import { marketAsset, marketMetadata } from "./market-download.ts";

const marketFiles = new Map([
  ["index.html", "text/html"],
  ["catalog.json", "application/json"],
  ["official-releases.json", "application/json"],
  ["assets/catalog.js", "text/javascript"],
  ["assets/catalog-validation.js", "text/javascript"],
  ["assets/symbols.js", "text/javascript"],
  ["assets/market.js", "text/javascript"],
  ["assets/market.css", "text/css"],
  ["assets/whale.svg", "image/svg+xml"],
]);

const directoryPrefix = (path: string) => path.endsWith(pathSep) ? path : path + pathSep;

export async function startWeb(config: any, services: any, runtime: any) {
  const { logger, memory, sessions } = services;
  // 上传图跟着实际记忆根走：配了 memory.root 时，落盘、[[img:]] 引用、/api/media 与备份必须是同一处。
  const memoryRoot = resolvePath(memory?.root ?? "memory");
  const memoryPrefix = (() => {
    const rel = relativePath(resolvePath("."), memoryRoot).split(pathSep).join("/");
    return !rel || rel === "." ? "" : rel.endsWith("/") ? rel : rel + "/";
  })();
  const channels = services.channels ?? new Channels(memory, sessions, config);
  const tokens = new Set<string>();
  const transfers = new PersonaTransfers(runtime.personaTransfers, services);
  // Only a top-level console document gets a tab key. Never put it in plugin
  // frames, plugin request headers, URLs, or browser storage.
  const transferTabs = new Map<string, string | undefined>();
  const resetTransfers = () => { transferTabs.clear(); transfers.reset(); };
  const routes = new PluginWebRegistry();
  const official = new OfficialPlugins(runtime);
  // Only wrap direct reads. Package plans and lists already acquire their own
  // read access, and must not nest it when a commit is waiting for readers.
  const pluginView = <T>(read: () => Promise<T>): Promise<T> =>
    runtime.managePackages ? runtime.managePackages(read, "read") : read();
  const cacheDiagnostics = new CacheDiagnostics(services.modelConfig, services.executionArchive?.root);
  const lifetime = new AbortController();
  // 等上一笔运行设置完成热应用或重载，再处理下一笔，避免在进程切换时跳过新值。
  let runtimeWrites = Promise.resolve();
  let lastCommunityReviews: ReviewedCommunityEntry[] | undefined;
  // 本轮输入信箱：本轮还在跑时网页端可以往里塞话，等下一次请求模型前生效。
  // 按「轮」存，不按会话：两个窗口同时跑同一会话时，A 的补充不会落进 B 的回合。
  const webInboxes = new Map<string, TurnInput>();
  // 网页图片上传：一次最多 4 张、单张 4MiB、合计 16MiB，落盘后只在历史里留路径。
  const uploadLimit = Object.freeze({ images: 4, imageBytes: 4 * 1024 * 1024, totalBytes: 16 * 1024 * 1024 });
  const saveUploads = async (id: unknown, value: unknown) => {
    if (value === undefined || value === null) return [] as { path: string; mimeType: string; data: Buffer }[];
    if (!Array.isArray(value)) throw Error("图片列表格式无效");
    if (!value.length) return [];
    if (value.length > uploadLimit.images) throw Error("一次最多发送 " + uploadLimit.images + " 张图片");
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw Error("会话 ID 无效");
    const sessionId = id;
    const parts: { type: "image"; mimeType: string; data: Buffer }[] = [];
    for (const item of value) {
      if (!item || typeof item.mimeType !== "string" || typeof item.data !== "string")
        throw Error("图片格式无效");
      if (!["image/png", "image/jpeg", "image/webp"].includes(item.mimeType))
        throw Error("只支持 PNG、JPEG、WebP 图片");
      if (item.data.length > Math.ceil(uploadLimit.imageBytes / 3) * 4)
        throw Error("单张图片需在 4MiB 以内");
      const decoded = Buffer.from(item.data, "base64");
      if (decoded.toString("base64") !== item.data) throw Error("图片 base64 格式无效");
      if (!decoded.byteLength || decoded.byteLength > uploadLimit.imageBytes)
        throw Error("单张图片需在 4MiB 以内");
      parts.push({ type: "image", mimeType: item.mimeType, data: decoded });
    }
    if (parts.reduce((sum, part) => sum + part.data.byteLength, 0) > uploadLimit.totalBytes)
      throw Error("图片合计需在 16MiB 以内");
    // 复用工具多媒体的签名校验：MIME 与文件头必须对得上。
    const checked = toolContentSnapshot(parts);
    const dir = resolvePath(memoryRoot, "uploads", sessionId);
    await mkdir(dir, { recursive: true });
    const batch = Date.now() + "-" + randomBytes(16).toString("hex");
    const saved: { path: string; mimeType: string; data: Buffer }[] = [];
    try {
      for (const [index, part] of checked.entries()) {
        if (part.type !== "image") continue;
        const ext = part.mimeType === "image/png" ? "png" : part.mimeType === "image/jpeg" ? "jpg" : "webp";
        const name = batch + "-" + (index + 1) + "." + ext;
        const bytes = Buffer.from(part.data);
        const file = await open(resolvePath(dir, name), "wx");
        saved.push({ path: memoryPrefix + "uploads/" + sessionId + "/" + name, mimeType: part.mimeType, data: bytes });
        try {
          await file.writeFile(bytes);
        } finally {
          await file.close();
        }
      }
    } catch (error) {
      // 只回收本批独占创建的文件，包括当前写到一半或关闭失败的文件。
      await Promise.all(saved.map((item) => rm(resolvePath(item.path), { force: true }).catch((problem) => {
        logger.warn("回收未完成的上传图片失败", { path: item.path, error: problem });
      })));
      throw error;
    }
    return saved;
  };

  const reviewedPackages = async () => {
    try {
      lastCommunityReviews = await readPublishedCommunityReviews(lifetime.signal, networkFetch, undefined, true);
      return lastCommunityReviews;
    }
    catch {
      throw Object.assign(Error("暂时无法核对社区插件的审核记录。请稍后重试，或查看作者的安装说明。"), { status: 503 });
    }
  };
  const hostUpdates: HostUpdates = services.hostUpdates ?? new HostUpdates(runtime.root,
    JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).version);
  async function reviewedManager(reviews: ReviewedCommunityEntry[], ids: ReadonlySet<string>, registry?: Record<string, any> | null) {
    const available = new Map(reviews.map(entry => [entry.id, entry]));
    const visited = new Set<string>();
    function usesOfficial(id: string): boolean {
      if (visited.has(id)) return false;
      visited.add(id);
      const entry = available.get(id);
      return !entry || entry.dependencies.some(usesOfficial);
    }
    const needsOfficial = [...ids].some(usesOfficial);
    return new CommunityPackages(runtime, reviews, !needsOfficial ? undefined :
      registry ? officialUpdateEntries(registry, undefined, lifetime.signal) : await readOfficialUpdateEntries(lifetime.signal));
  }
  const pluginUpdates = new PluginUpdates(lifetime.signal, async (reviews, ids, registry) =>
    (await reviewedManager(reviews, ids, registry)).compatibleUpdateVersions(ids));
  let officialRead: ReturnType<typeof official.list> | undefined;
  let lastOfficial: { time: number; result: Awaited<ReturnType<typeof official.list>> } | undefined;
  const marketplace = runtime.setMarketplace && new Marketplace(runtime,
    new MarketplacePackages(runtime, lifetime.signal, () => { lastOfficial = undefined; }),
    () => lifetime.signal.aborted || !!services.hostStarting?.());
  if (marketplace) runtime.setMarketplace(marketplace);
  function officialList(forNotice = false) {
    if (officialRead) return officialRead;
    // A concurrently opened management page already checks file ownership. Brief reuse
    // is only for advisory badges. Every package change still revalidates its own plan.
    if (forNotice && lastOfficial && Date.now() - lastOfficial.time < 30_000) return Promise.resolve(lastOfficial.result);
    officialRead = official.list().then(result => {
      lastOfficial = { time: Date.now(), result };
      return result;
    }).finally(() => { officialRead = undefined; });
    return officialRead;
  }
  const register = (method: string, path: string, handler: any) => routes.register("", lifetime.signal, method, path, handler);
  const assets = new Set([
    "styles.css",
    "models.css",
    "app.js",
    "rich.js",
    "api.js",
    "icons.js",
    "models.js",
    "views.js",
    "official-plugins.js",
    "package-progress.js",
    "community-icons.js",
    "plugin-store.js",
    "marketplace.js",
    "plugin-updates.js",
    "host-updates.js",
    "console-access.js",
    "network-settings.js",
    "plugin-timeouts.js",
    "plugin-hibernation.js",
    "personas.js",
    "persona-transfer.js",
    "memory.js",
    "context.js",
    "extensions.js",
  ]);
  const loginToken = (req: IncomingMessage) =>
    (req.headers.cookie ?? "").match(/(?:^|; )whale=([a-f0-9]+)/)?.[1] ?? "";
  const authorized = (req: IncomingMessage) => tokens.has(loginToken(req));
  const body = async (req: any, limit = 65536) => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw Error("请求过大");
      chunks.push(chunk);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    } catch {
      throw Error("请求 JSON 格式无效");
    }
  };
  const savePersona = (input: any) => {
    if (sessions.memoryMaintenance) throw Error("记忆恢复中，请稍后编辑人格");
    return memory.serial(() => {
      if (sessions.memoryMaintenance) throw Error("记忆恢复中，请稍后编辑人格");
      return services.modelConfig.savePersona(input);
    });
  };
  const handleRequest: RequestListener = async (req, res) => {
    const send = (status: number, value: any) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(value));
    };
    try {
      if (services.hostStarting?.()) return send(503, { error: "本体正在启动，请稍后重试。" });
      if (!access.allows(req)) return send(403, { error: "来源无效" });
      const pathname = req.url?.split("?", 1)[0] ?? "";
      if (req.method === "GET" && pathname === "/market") {
        res.writeHead(308, { Location: "/market/" + req.url!.slice(pathname.length) });
        return res.end();
      }
      if (req.method === "GET" && pathname.startsWith("/market/")) {
        const file = pathname.slice("/market/".length) || "index.html";
        if (file === "index.html" && authorized(req)) {
          res.writeHead(302, { Location: "/#market", Vary: "Cookie", "Cache-Control": "no-store" });
          return res.end();
        }
        const type = marketFiles.get(file);
        if (!type) return send(404, { error: "文件不存在" });
        const content = await readFile(new URL("../market/" + file, import.meta.url));
        res.writeHead(200, {
          "Content-Type": type + "; charset=utf-8",
          ...(file === "index.html" ? { Vary: "Cookie" } : {}),
          "Cache-Control": "no-cache",
          "X-Content-Type-Options": "nosniff",
          "X-Frame-Options": "DENY",
          "Content-Security-Policy":
            "default-src 'self'; img-src 'self' https://raw.githubusercontent.com/iinukami/whalelife/main/market/assets/community-icons/; connect-src 'self' https://raw.githubusercontent.com; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        });
        return res.end(content);
      }
      if (req.method === "GET" && req.url?.startsWith("/ui/")) {
        const asset = req.url.slice(4);
        if (!assets.has(asset)) return send(404, { error: "文件不存在" });
        res.writeHead(200, {
          "Content-Type": asset.endsWith(".css")
            ? "text/css; charset=utf-8"
            : "text/javascript; charset=utf-8",
          "Cache-Control": "no-cache",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(await readFile(new URL("./ui/" + asset, import.meta.url)));
        return;
      }
      if (req.method === "GET" && req.url === "/") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Frame-Options": "DENY",
          "Content-Security-Policy":
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://raw.githubusercontent.com/iinukami/whalelife/main/market/assets/community-icons/; connect-src 'self' https://raw.githubusercontent.com/iinukami/whalelife/main/market/catalog.json; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'",
        });
        let html = await readFile(new URL("./ui/index.html", import.meta.url), "utf8");
        // HTTP on a LAN does not necessarily carry Fetch Metadata headers.
        const dest = req.headers["sec-fetch-dest"], mode = req.headers["sec-fetch-mode"];
        if (req.headers.accept?.includes("text/html") && ((dest === "document" && mode === "navigate") ||
            (!dest && !mode && !req.headers.origin))) {
          const tab = randomBytes(16).toString("hex");
          if (transferTabs.size >= 512) transferTabs.delete(transferTabs.keys().next().value!);
          transferTabs.set(tab, authorized(req) ? loginToken(req) : undefined);
          html = html.replace("<head>", `<head><meta name="wl-persona-tab" content="${tab}"><meta name="wl-market-tab" content="${tab}">`);
        }
        res.end(html);
        return;
      }
      if (req.method === "POST" && req.url === "/api/login") {
        const input = await body(req);
        if (!access.allows(req)) return send(403, { error: "来源无效" });
        const expected = access.password;
        const actual = String(input.password ?? "");
        if (
          expected &&
          (Buffer.byteLength(actual) !== Buffer.byteLength(expected) ||
            !timingSafeEqual(Buffer.from(actual), Buffer.from(expected)))
        )
          return send(401, { error: "访问密码错误" });
        const token = randomBytes(32).toString("hex");
        tokens.add(token);
        res.setHeader(
          "Set-Cookie",
          `whale=${token}; HttpOnly; SameSite=Strict; Path=/`,
        );
        return send(200, { ok: true });
      }
      if (!authorized(req)) return send(401, { error: "请先登录" });
      if (pathname === "/api/plugin-packages/progress" && req.method === "GET")
        return send(200, runtime.packageProgress.snapshot());
      if (marketplace && pathname === "/api/marketplace" && req.method === "GET")
        return send(200, await pluginView(() => marketplace.view()));
      if (marketplace && req.method === "POST" &&
          (pathname === "/api/marketplace/settings" || pathname === "/api/marketplace/decide")) {
        const { origin, referer } = req.headers;
        const site = req.headers["sec-fetch-site"], dest = req.headers["sec-fetch-dest"];
        if (!origin || referer !== origin + "/" || (site && site !== "same-origin") || (dest && dest !== "empty") ||
            req.headers["content-type"]?.split(";")[0].trim() !== "application/json")
          return send(403, { error: "请从主干控制台处理商店申请。" });
        const { tab, ...input } = (await body(req, 4096)) ?? {};
        const session = loginToken(req);
        if (!transferTabs.has(tab) || (transferTabs.get(tab) ?? session) !== session)
          return send(403, { error: "控制台窗口已失效，请刷新后再试。" });
        transferTabs.set(tab, session);
        const valid = () => transferTabs.get(tab) === session && authorized(req) && access.allows(req);
        if (pathname.endsWith("/settings")) await marketplace.configure(input, valid);
        else await marketplace.decide(input, valid);
        return send(200, await pluginView(() => marketplace.view()));
      }
      if (pathname === "/api/persona/transfer" && req.method === "POST") {
        const { origin, referer } = req.headers;
        const site = req.headers["sec-fetch-site"], dest = req.headers["sec-fetch-dest"];
        if (!origin || referer !== origin + "/" || (site && site !== "same-origin") || (dest && dest !== "empty") ||
            req.headers["content-type"]?.split(";")[0] !== "application/json")
          return send(403, { error: "请从主干控制台发起人格操作" });
        const stop = new AbortController();
        const abort = () => stop.abort();
        res.once("close", abort);
        try {
          const input = await body(req, 6 * 1024 * 1024);
          const session = loginToken(req), tab = input?.tab;
          if (!transferTabs.has(tab) || (transferTabs.get(tab) ?? session) !== session)
            return send(403, { error: "控制台窗口已失效，请刷新后再试" });
          transferTabs.set(tab, session);
          const signal = AbortSignal.any([lifetime.signal, stop.signal]);
          const result = await transfers.handle(input, session, signal,
            () => transferTabs.get(tab) === session && authorized(req) && access.allows(req));
          return send(200, result);
        } catch (error) {
          // Do not forward parser errors, card bytes, prompt contents or tickets to the generic logger.
          if (!res.destroyed) return send(400, { error: error instanceof TransferError ? error.message : "人格操作失败，请检查文件或重新预览" });
          return;
        } finally { res.off("close", abort); }
      }
      if (pathname === "/api/console/access" && req.method === "GET") return send(200, access.view());
      if (pathname === "/api/console/access" && req.method === "POST") {
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
          return send(415, { error: "请使用 JSON 提交访问设置。" });
        return send(200, await access.update(await body(req), res, () => authorized(req) && access.allows(req)));
      }
      if (pathname === "/api/network" && (req.method === "GET" || req.method === "POST")) {
        const { revision, settings } = services.modelConfig.networkSettings();
        const view = (value: typeof settings) => ({
          settings: value, effective: networkProxySummary(),
          ...(value.url && !normalizeProxyURL(value.url) ? { invalidProxy: true } : {}),
        });
        if (req.method === "GET") return send(200, { revision, ...view(settings) });
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
          return send(415, { error: "请使用 JSON 提交网络设置。" });
        const input = await body(req, 8192);
        if (!input || typeof input !== "object" || Array.isArray(input) ||
            (input.enabled !== undefined && typeof input.enabled !== "boolean") ||
            (input.url !== undefined && typeof input.url !== "string") ||
            (input.no_proxy !== undefined && typeof input.no_proxy !== "string") ||
            (input.direct_fallback !== undefined && typeof input.direct_fallback !== "boolean"))
          return send(400, { error: "网络设置格式无效。" });
        if (input.revision !== revision) return send(409, { error: "网络设置已变化，请刷新后重新编辑。" });
        const url = input.url === undefined ? settings.url : input.url.trim();
        const noProxy = input.no_proxy ?? settings.no_proxy;
        const wantsFallback = input.direct_fallback === undefined ? settings.direct_fallback === true : input.direct_fallback;
        // 用户明确关掉直连回退时，运行中的回退必须真的停：这份设置整体应用不了（例如开着代理却清空地址、
        // 又没有环境变量代理，或者下载源写错）时也要停，并明确报错说明当前状态，不能回「已保存」后继续直连。
        const stopFallback = () => {
          if (wantsFallback) return "";
          // 运行中本来就没在用代理时，没有可说的；已经关过一次的也继续看磁盘说清状态。
          if (networkProxySummary().source === null) return "";
          setRunningDirectFallback(false);
          const now = networkProxySummary();
          const running = `当前运行中仍是${now.enabled ? "代理 " + now.url : "不使用代理"}，直连回退已关闭。`;
          // 磁盘上的回退还开着（这次没保存成，或上一回失败后一直没保存成）：提醒不能只在第一次关闭时出现。
          return settings.direct_fallback === true
            ? `${running}本次设置未保存。直连回退仅在当前运行中临时关闭，重启或重新保存网络设置后可能恢复。请修正代理地址，再保存关闭状态。`
            : running;
        };
        if (url.length > 512 || noProxy.length > 1024) return send(400, { error: `代理地址或 NO_PROXY 过长。${stopFallback()}` });
        let downloads;
        try {
          downloads = normalizeDownloadSettings({
            download_mode: input.download_mode === undefined ? settings.download_mode : input.download_mode,
            mirror_url: input.mirror_url === undefined ? settings.mirror_url : input.mirror_url,
          });
        } catch (error) {
          // 下载源写错也让整份设置存不进去：回退照样先停，并说清当前运行状态。
          return send(400, { error: `${error instanceof Error ? error.message : "请检查下载源设置。"}${stopFallback()}` });
        }
        const candidate = { enabled: input.enabled ?? settings.enabled, url, no_proxy: noProxy,
          direct_fallback: wantsFallback, ...downloads };
        const proxyChanged = candidate.enabled !== settings.enabled || url !== settings.url || noProxy !== settings.no_proxy ||
          candidate.direct_fallback !== (settings.direct_fallback === true);
        // 磁盘值与输入一致，运行值仍可能不是这一份（配置在进程运行期间被外部改过，之后在控制台保存了同样的值）。
        // 这时也得重建分发器，否则接口回 200、页面显示已保存，实际请求仍按旧的开关走。
        const applyProxy = proxyChanged || networkProxyNeedsApply(candidate, process.env);
        if (applyProxy) {
          if (url && !normalizeProxyURL(url) && (url !== settings.url || candidate.enabled))
            return send(400, { error: `${proxyAddressError}。${stopFallback()}` });
          try { validateNetworkProxy(candidate, process.env); }
          catch (error) {
            const reason = error instanceof Error && error.message ? error.message
              : "请填写有效的 HTTP 代理地址，或设置可用的 HTTPS_PROXY / HTTP_PROXY 环境变量。";
            return send(400, { error: `代理设置未生效：${reason}。${stopFallback()}` });
          }
        }
        const saved = await services.modelConfig.setNetworkSettings(revision, candidate);
        // 只改下载源时不要重建代理，避免中断已在途的请求。
        if (applyProxy) configureNetworkProxy(saved.settings, process.env);
        configureDownloadSources(saved.settings);
        return send(200, { revision: saved.revision, ...view(saved.settings) });
      }
      if (pathname === "/api/network/test" && req.method === "POST") {
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
          return send(415, { error: "请使用 JSON 提交测试请求。" });
        const input = await body(req, 8192);
        // 面板会带上当前（可能尚未保存的）输入；没有字段时回退到已生效的配置。
        const hasCandidate = input && ["enabled", "url", "no_proxy"].some(key => typeof input[key] !== "undefined");
        const url = typeof input?.url === "string" ? input.url : "";
        const noProxy = typeof input?.no_proxy === "string" ? input.no_proxy : "";
        if (url.length > 512 || noProxy.length > 1024) return send(400, { error: "代理地址或 NO_PROXY 过长。" });
        const candidate = hasCandidate
          ? { enabled: input?.enabled === true, url, no_proxy: noProxy }
          : undefined;
        return send(200, await testProxyConnection("https://github.com", 15_000, candidate));
      }
      if (pathname === "/api/plugin-hibernation" && (req.method === "GET" || req.method === "POST")) {
        const current = services.modelConfig.pluginHibernationSettings();
        const view = (value: typeof current) => ({ ...value, plugins: runtime.hibernationSnapshot() });
        if (req.method === "GET") return send(200, await pluginView(async () => view(current)));
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
          return send(415, { error: "请使用 JSON 提交插件休眠设置。" });
        const input = await body(req);
        if (!input || typeof input.revision !== "string" || typeof input.enabled !== "boolean" ||
            !Number.isSafeInteger(input.idleMinutes) || !Array.isArray(input.alwaysOn) ||
            !input.alwaysOn.every(validPluginId) ||
            Object.keys(input).some(key => !["revision", "enabled", "idleMinutes", "alwaysOn", "idleMinutesByPlugin"].includes(key)))
          return send(400, { error: "插件休眠设置格式无效。" });
        // 单插件闲置时间可以不传（老页面）：沿用现存的覆盖，不清空；形状和数值由同一份 normalize 校验。
        let settings;
        try {
          settings = normalizeHibernation({ enabled: input.enabled, idleMinutes: input.idleMinutes,
            alwaysOn: input.alwaysOn,
            idleMinutesByPlugin: input.idleMinutesByPlugin === undefined ? current.idleMinutesByPlugin : input.idleMinutesByPlugin });
        } catch (error) {
          return send(400, { error: (error as Error).message });
        }
        if (input.revision !== current.revision)
          return send(409, { error: "插件运行设置已变化，请刷新后重新编辑。" });
        const write = runtimeWrites.then(async () => {
          // 已卸载插件的旧选择可保留或移除，不能预先为未安装的插件添加选择。
          const allowed = new Set(current.alwaysOn);
          for (const plugin of runtime.list()) if (!plugin.builtin) allowed.add(plugin.id);
          for (const id of input.alwaysOn) if (!allowed.has(id))
            return send(404, { error: "找不到已安装的扩展插件：" + id.slice(0, 80) });
          const known = new Set(Object.keys(current.idleMinutesByPlugin));
          for (const id of Object.keys(settings.idleMinutesByPlugin)) if (!allowed.has(id) && !known.has(id))
            return send(404, { error: "找不到已安装的扩展插件：" + id.slice(0, 80) });
          const saved = await services.modelConfig.setPluginHibernationSettings(input.revision, settings);
          const { revision: _revision, ...savedSettings } = saved;
          await runtime.setHibernation(savedSettings);
          send(200, view(saved));
        });
        runtimeWrites = write.catch(() => {});
        return await write;
      }
      if (pathname === "/api/plugin-runtime" && (req.method === "GET" || req.method === "POST")) {
        const current = services.modelConfig.pluginRuntimeSettings();
        const view = (value: typeof current) => ({ ...value, defaultCallTimeoutMs, bounds: callTimeoutBounds,
          activeGlobalMs: runtime.globalCallTimeoutMs ?? current.callTimeoutMs,
          activeCallTimeouts: runtime?.activeCallTimeouts?.() ?? {} });
        if (req.method === "GET") return send(200, await pluginView(async () => view(current)));
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
          return send(415, { error: "请使用 JSON 提交插件运行设置。" });
        const input = await body(req, 8192);
        if (!input || typeof input !== "object" || Array.isArray(input))
          return send(400, { error: "插件运行设置格式无效。" });
        if (input.revision !== current.revision) return send(409, { error: "插件运行设置已变化，请刷新后重新编辑。" });
        if (input.reload !== undefined && typeof input.reload !== "boolean")
          return send(400, { error: "reload 只能是布尔值。" });
        const patch: { callTimeoutMs?: number; overrides?: Record<string, number | null> } = {};
        if (input.callTimeoutMs !== undefined) {
          if (!validCallTimeout(input.callTimeoutMs))
            return send(400, { error: `调用时长须在 ${callTimeoutBounds.min}–${callTimeoutBounds.max} 毫秒之间。` });
          patch.callTimeoutMs = input.callTimeoutMs;
        }
        if (input.overrides !== undefined) {
          if (!input.overrides || typeof input.overrides !== "object" || Array.isArray(input.overrides))
            return send(400, { error: "单个插件的调用时长格式无效。" });
          const installed = new Set(runtime.list().filter((p: { builtin?: boolean }) => !p.builtin).map((p: { id: string }) => p.id));
          const overrides: Record<string, number | null> = {};
          for (const [id, value] of Object.entries(input.overrides)) {
            if (!validCallTimeoutId(id)) return send(400, { error: "插件 ID 无效：" + id.slice(0, 80) });
            if (value !== null && !validCallTimeout(value))
              return send(400, { error: `单个插件的调用时长须在 ${callTimeoutBounds.min}–${callTimeoutBounds.max} 毫秒之间，或留空跟随全局。` });
            // 已卸载插件遗留的覆盖仍允许删除。
            if (!installed.has(id) && !(value === null && Object.hasOwn(current.callTimeouts, id)))
              return send(404, { error: "找不到已安装的扩展插件：" + id.slice(0, 80) });
            overrides[id] = value as number | null;
          }
          if (Object.keys(overrides).length) patch.overrides = overrides;
        }
        if (patch.callTimeoutMs === undefined && patch.overrides === undefined)
          return send(400, { error: "没有要保存的插件运行设置。" });
        const write = runtimeWrites.then(async () => {
          const saved = await services.modelConfig.setPluginRuntimeSettings(current.revision, patch);
          // 单插件覆盖马上交给运行时（对该插件 reload 后生效）；全局值要重启宿主才生效，这里不动。
          if (patch.overrides !== undefined) runtime?.setPluginCallTimeouts?.(saved.callTimeouts);
          let reloaded: { id: string; ok: boolean; status?: string; error?: string }[] | undefined;
          if (input.reload === true && patch.overrides !== undefined && typeof runtime?.action === "function") {
            const statuses = new Map(runtime.list().map((p: { id: string; status?: string }) => [p.id, p.status]));
            reloaded = [];
            for (const id of Object.keys(patch.overrides)) {
              if (statuses.get(id) !== "active") continue;
              try {
                const record = await runtime.action(id, "reload", { onlyIfActive: true });
                if (!record) continue;
                const ok = record?.status === "active";
                reloaded.push({ id, ok, status: record?.status, ...(ok ? {} : { error: String(record?.error ?? "插件未在运行") }) });
              } catch (error) {
                reloaded.push({ id, ok: false, error: String((error as Error)?.message ?? error).slice(0, 300) });
              }
            }
            if (!reloaded.length) reloaded = undefined;
          }
          return { ...view(saved), ...(reloaded ? { reloaded } : {}) };
        });
        runtimeWrites = write.then(() => {}, () => {});
        return send(200, await write);
      }
      const icon = /^\/api\/market-icons\/([a-f0-9]{64})\.png$/.exec(pathname);
      if (icon && req.method === "GET") {
        try {
          const png = await marketAsset("icon", icon[1], lifetime.signal);
          res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "private, max-age=31536000, immutable",
            "X-Content-Type-Options": "nosniff" });
          return res.end(png);
        } catch { return send(404, { error: "插件图标暂不可用。" }); }
      }
      if (pathname === "/api/market-catalog" && req.method === "GET") {
        try {
          const catalog = await marketMetadata("catalog.json", lifetime.signal);
          return send(200, JSON.parse(catalog.toString("utf8")));
        } catch (error) {
          logger.warn("插件目录读取失败", { error });
          return send(502, { error: "暂时无法获取插件目录，请稍后重试。" });
        }
      }
      if (pathname === "/api/community-plugins/manage" && req.method === "GET") {
        const { plugins } = await pluginView(() => installedCommunityPackages(runtime, lastCommunityReviews));
        return send(200, { plugins });
      }
      if (req.method === "POST" && (pathname === "/api/official-plugins/uninstall/preview" || pathname === "/api/community-plugins/uninstall/preview" ||
          pathname === "/api/community-plugins/uninstall/apply")) {
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
          return send(415, {error:"请使用 JSON 提交操作。"});
        const input = await body(req, 4096), apply = pathname.endsWith("/apply");
        if (!input || !validPluginId(input.id) || Object.keys(input).some(key => key !== "id" && !(apply && key === "planKey")) ||
            (apply && (typeof input.planKey !== "string" || !/^[a-f0-9]{64}$/.test(input.planKey))))
          return send(400, {error:"请先查看插件的卸载计划，再确认卸载。"});
        if (pathname === "/api/official-plugins/uninstall/preview")
          return send(200, await OfficialPlugins.forRemoval(runtime, lastCommunityReviews).uninstallPlan(input.id));
        const packages = await pluginView(() => installedCommunityPackages(runtime, lastCommunityReviews));
        if (!apply) return send(200, await packages.preview(input.id));
        try { return send(200, await packages.apply(input.id, input.planKey)); }
        finally { lastOfficial = undefined; }
      }
      if (pathname === "/api/community-plugins" && req.method === "GET") {
        const reviews = await reviewedPackages();
        if (!reviews.length) return send(200, { plugins: [] });
        const manager = await reviewedManager(reviews, new Set(reviews.map(r => r.id)))
          .catch(() => new CommunityPackages(runtime, reviews, []));
        return send(200, await manager.list());
      }
      if (pathname === "/api/community-plugins/apply" && req.method === "POST") {
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
          return send(415, { error: "请使用 JSON 提交操作。" });
        const input = await body(req, 4096);
        if (!input || input.action !== "install" || typeof input.id !== "string" ||
            typeof input.planKey !== "string" || !/^[a-f0-9]{64}$/.test(input.planKey) ||
            Object.keys(input).some(key => !["id", "action", "planKey"].includes(key)))
          return send(400, {error: "请先查看商店提供的安装计划，再确认安装。"});
        // Re-read the maintainer's approvals on confirmation, including revocations and changed packages.
        const reviews = await reviewedPackages();
        try { return send(200, await (await reviewedManager(reviews, new Set([input.id]))).apply(input)); }
        finally { lastOfficial = undefined; }
      }
      if (pathname === "/api/host-update" && req.method === "GET")
        return send(200, await hostUpdates.view());
      if (["/api/host-update/check", "/api/host-update/apply"].includes(pathname) && req.method === "POST") {
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
          return send(415, { error: "请使用 JSON 提交操作。" });
        const input = await body(req, 4096);
        if (pathname.endsWith("/check")) return send(200, await hostUpdates.check());
        return send(202, await hostUpdates.apply(input));
      }
      if (pathname === "/api/plugin-updates" && req.method === "GET")
        return send(200, await pluginView(async () => pluginUpdates.snapshot(runtime.list())));
      if (pathname === "/api/plugin-updates/check" && req.method === "POST") {
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
          return send(415, { error: "请使用 JSON 提交操作。" });
        await body(req, 4096);
        let officialUpdates: OfficialPlugins | undefined;
        const reviewed = (registry: Record<string, any>, reviews: ReviewedCommunityEntry[]) =>
          officialUpdates ??= OfficialPlugins.forUpdate(runtime, officialUpdateEntries(registry, undefined, lifetime.signal), reviews);
        return send(200, await pluginUpdates.list(await pluginView(async () => runtime.list()), (registry, reviews) => registry ? reviewed(registry, reviews).list() : officialList(true),
          (registry, ids, reviews) => reviewed(registry, reviews).compatibleUpdateVersions(ids)));
      }
      if (req.method === "POST" && (pathname === "/api/plugin-updates/preview" || pathname === "/api/plugin-updates/apply")) {
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
          return send(415, {error:"请使用 JSON 提交操作。"});
        const input = await body(req, 4096);
        const apply = pathname.endsWith("/apply");
        const fields = apply ? ["id","source","version","planKey"] : ["id","source","version"];
        if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !fields.includes(key)))
          return send(400, {error:"请使用商店提供的更新计划。"});
        const installed = await pluginView(async () => runtime.list());
        const notice = pluginUpdates.snapshot(installed).updates.find(row => row.id === input.id &&
          row.source === input.source && row.latestVersion === input.version);
        if (!notice) return send(409, apply
          ? {error:"更新检查结果已变化，请重新打开更新预览并确认。"}
          : {code:"PLUGIN_UPDATE_CHECK_REQUIRED", error:"更新检查结果已失效，请重新点击更新。"});
        if (apply && (typeof input.planKey !== "string" || !/^[0-9a-f]{64}$/.test(input.planKey)))
          return send(409, {error:"请重新查看更新计划并确认。"});
        // Both preview and confirmation re-read the published approvals. Never accept
        // a download URL, checksum, dependency list or filesystem path from the UI.
        try {
          if (notice.source === "community") {
            const reviews = await reviewedPackages();
            const owner = reviews.find(r => r.id === notice.id && r.repository === notice.repository);
            if (!owner) return send(409, {error:"社区插件的审核记录或仓库已发生变化，请重新检查更新。"});
            const packages = await reviewedManager(reviews, new Set([notice.id]));
            return send(200, apply ? await packages.applyUpdate({ id:notice.id, version:notice.latestVersion, planKey:input.planKey })
              : await packages.updatePlan(notice.id, notice.latestVersion));
          }
          const hasChild = installed.some((p: {id: string}) => p.id.startsWith(notice.runtimeId + "/"));
          const reviews = hasChild ? await reviewedPackages().catch(() => []) : [];
          const packages = OfficialPlugins.forUpdate(runtime, await readOfficialUpdateEntries(lifetime.signal), reviews);
          return send(200, apply ? await packages.apply({ action:"update", id:notice.id, version:notice.latestVersion, planKey:input.planKey })
            : await packages.updatePlan(notice.id, notice.latestVersion));
        } finally { if (apply) lastOfficial = undefined; }
      }
      if (pathname === "/api/official-plugins" && req.method === "GET") return send(200, await officialList());
      if (pathname === "/api/official-plugins/apply" && req.method === "POST") {
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
          return send(415, { error: "请使用 JSON 提交操作。" });
        const input = await body(req, 4096);
        if (input?.action !== "install" && input?.action !== "uninstall")
          return send(409, {error:"请选择安装或卸载。更新请从商店手动检查并确认。"});
        const packages = input.action === "uninstall" ? OfficialPlugins.forRemoval(runtime, lastCommunityReviews) : official;
        try { return send(200, await packages.apply(input)); }
        finally { lastOfficial = undefined; }
      }
      const memoryUrl = new URL(req.url!, access.localUrl);
      if (memoryUrl.pathname === "/api/session/list" && req.method === "GET") {
        const entries = await memory.listSessionMeta();
        return send(200, { items: Object.entries<any>(entries).filter(([, meta]) => !meta.deleted)
          .map(([id, meta]) => ({ id, name: meta.name || id, updatedAt: meta.updatedAt }))
          .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || "") || a.id.localeCompare(b.id)) });
      }
      if (memoryUrl.pathname === "/api/session/current" && ["GET", "POST"].includes(req.method!)) {
        const input = req.method === "POST" ? await body(req, 4096) : {};
        return send(200, { id: await sessions.current({ id: input.id, create: input.create, legacyId: input.legacyId }, lifetime.signal) });
      }
      if (memoryUrl.pathname === "/api/memory/local-facts") {
        if (req.method === "GET")
          return send(
            200,
            await services.memoryEngine.localFacts(
              memoryUrl.searchParams.get("id"),
            ),
          );
        if (req.method === "POST") {
          const input = await body(req, 4096);
          if (typeof input.revision !== "string")
            throw Error("请先读取事实版本");
          return send(
            200,
            await services.memoryEngine.saveLocalFacts(
              input.id,
              input.text,
              input.revision,
            ),
          );
        }
      }
      if (memoryUrl.pathname === "/api/memory/knowledge") {
        if (req.method === "GET")
          return send(
            200,
            await services.memoryEngine.inspect(
              memoryUrl.searchParams.get("id"),
              memoryUrl.searchParams.get("query") || "",
              memoryUrl.searchParams.get("archived") === "true",
              {
                offset: Number(memoryUrl.searchParams.get("offset") ?? "0"),
                limit: Number(memoryUrl.searchParams.get("limit") ?? "25"),
              },
              (refs: ChannelDeliveryRef[]) => channels.describeDeliveries(refs, lifetime.signal),
            ),
          );
        if (req.method === "POST") {
          const input = await body(req);
          return send(
            200,
            await services.memoryEngine.change(
              input.id,
              input.record_id,
              input.action,
              input.space_id,
            ),
          );
        }
      }
      if (
        req.method === "POST" &&
        memoryUrl.pathname === "/api/memory/settings"
      ) {
        const input = await body(req);
        const saved = await services.memoryEngine.settings(input.id, input.settings, input.memberships);
        if (input.settings?.daily_memory_tokens !== undefined || input.settings?.unlimited_memory_tokens !== undefined)
          sessions.diaries?.start(input.id, undefined, true);
        return send(200, saved);
      }
      if (req.method === "POST" && memoryUrl.pathname === "/api/memory/spaces")
        return send(
          200,
          await services.memoryEngine.createSpace((await body(req)).name),
        );
      if (req.method === "GET" && memoryUrl.pathname === "/api/session/context")
        return send(
          200,
          await sessions.contextStatus(memoryUrl.searchParams.get("id")),
        );
      if (req.method === "POST" && memoryUrl.pathname === "/api/memory/diary/retry")
        return send(200, await sessions.retryDiary((await body(req, 4096)).id));
      if (
        req.method === "POST" &&
        memoryUrl.pathname === "/api/session/context"
      ) {
        const input = await body(req);
        return send(200, await sessions.updateContext(input.id, input.context, input.diary_budget));
      }
      if (
        req.method === "POST" &&
        memoryUrl.pathname === "/api/memory/session/rename"
      )
        return send(
          200,
          await services.memoryAdmin.renameSession(await body(req)),
        );
      if (
        req.method === "POST" &&
        memoryUrl.pathname === "/api/memory/session/delete"
      )
        return send(
          200,
          await services.memoryAdmin.deleteSession(await body(req)),
        );
      if (req.method === "GET" && memoryUrl.pathname === "/api/memory")
        return send(
          200,
          await services.memoryAdmin.catalog({
            search: memoryUrl.searchParams.get("search") || "",
            offset: Number(memoryUrl.searchParams.get("offset") || 0),
            limit: Number(memoryUrl.searchParams.get("limit") || 25),
          }),
        );
      if (req.method === "GET" && memoryUrl.pathname === "/api/memory/facts")
        return send(200, await services.memoryAdmin.facts());
      if (req.method === "POST" && memoryUrl.pathname === "/api/memory/facts")
        return send(
          200,
          await services.memoryAdmin.saveFacts(await body(req, 131072)),
        );
      if (req.method === "POST" && memoryUrl.pathname === "/api/memory/session/tool-projection") {
        const input = await body(req, 4096);
        return send(200, await services.memoryEngine.setToolProjection(input.id, input.record_id, input.revision, input.enabled));
      }
      if (req.method === "GET" && memoryUrl.pathname === "/api/memory/session")
        return send(
          200,
          await services.memoryAdmin.session(
            memoryUrl.searchParams.get("id"),
            Number(memoryUrl.searchParams.get("offset") || 0),
            Number(memoryUrl.searchParams.get("limit") || 100),
            memoryUrl.searchParams.get("search") || "",
          ),
        );
      if (
        req.method === "GET" &&
        memoryUrl.pathname === "/api/memory/summaries"
      )
        return send(200, await services.memoryAdmin.summaries());
      if (req.method === "GET" && memoryUrl.pathname === "/api/memory/summary")
        return send(
          200,
          await services.memoryAdmin.summary(memoryUrl.searchParams.get("id")),
        );
      if (req.method === "GET" && memoryUrl.pathname === "/api/memory/backups")
        return send(200, await services.memoryAdmin.backups());
      if (req.method === "POST" && memoryUrl.pathname === "/api/memory/backup")
        return send(200, await services.memoryAdmin.backup());
      if (req.method === "POST" && memoryUrl.pathname === "/api/memory/restore")
        return send(200, await services.memoryAdmin.restore(await body(req)));
      if (req.method === "GET" && req.url?.startsWith("/api/persona?")) {
        const id = new URL(req.url, access.localUrl).searchParams.get("id");
        return send(200, await services.personaFiles.get(id));
      }
      if (req.method === "POST" && req.url === "/api/persona/config")
        return send(200, await savePersona(await body(req)));
      if (req.method === "POST" && req.url === "/api/persona/delete") {
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
          return send(415, { error: "请使用 JSON 提交删除确认" });
        const input = await body(req);
        const ensureIdle = () => {
          if (sessions.memoryMaintenance || sessions.blockedSessions.size)
            throw Object.assign(Error("记忆维护中，请稍后重试"), { status: 409 });
          if (sessions.locks.size || sessions.channelOperations.size || sessions.diaries.busy())
            throw Object.assign(Error("会话正在处理消息或整理日记，请结束后再删除人格"), { status: 409 });
          if (sessions.diaries.waitingForBudget(input?.id))
            throw Object.assign(Error("该人格仍有日记等待额度恢复，请整理完成后再删除"), { status: 409 });
        };
        ensureIdle();
        const result = await memory.serial(async () => {
          let release: (() => void) | undefined;
          try {
            return await services.modelConfig.deletePersona(input, () => {
              ensureIdle();
              release = channels.reservePersonaRemoval(input.id);
            });
          } finally {
            release?.();
          }
        });
        return send(200, result);
      }
      if (req.method === "POST" && req.url === "/api/persona") {
        const input = await body(req);
        const snapshot = services.modelConfig.snapshot();
        const selected = snapshot.personas.find((p: any) => p.id === input.id);
        if (!selected) return send(400, { error: "人格不存在" });
        const result = await savePersona({
          ...input,
          name: selected.name,
          model: selected.model,
          configRevision: snapshot.revision,
          activate: false,
        });
        return send(200, result.persona);
      }
      if (req.url === "/api/model-config" && req.method === "GET")
        return send(200, services.modelConfig.snapshot());
      if (req.url === "/api/model-config/presets" && req.method === "GET")
        return send(200, await pluginView(async () => ({ presets: runtime.listModelPresets() })));
      if (req.url === "/api/console/startup" && req.method === "POST") {
        const input = await body(req, 1024);
        return send(200, await services.modelConfig.setOpenBrowserOnStart(input?.openBrowserOnStart));
      }
      if (pathname === "/api/config/channel-reasoning" && req.method === "POST") {
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
          return send(415, { error: "请使用 JSON 提交操作" });
        const input = await body(req, 1024);
        return send(200, await services.modelConfig.setChannelReasoningVisible(input?.enabled, input?.revision));
      }
      if (pathname === "/api/cache-diagnostics" && req.method === "GET")
        return send(200, await cacheDiagnostics.check(memoryUrl.searchParams.get("model") ?? ""));
      if ((pathname === "/api/cache-diagnostics/test" || pathname === "/api/cache-diagnostics/apply") && req.method === "POST") {
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
          return send(415, { error: "请使用 JSON 提交操作" });
        const input = await body(req, 4096);
        if (pathname.endsWith("/apply")) return send(200, await cacheDiagnostics.apply(input));
        const cancellation = new AbortController();
        const cancel = () => { if (!res.writableEnded) cancellation.abort(); };
        res.once("close", cancel);
        try {
          if (res.destroyed) return;
          const result = await cacheDiagnostics.test(input, AbortSignal.any([cancellation.signal, lifetime.signal]));
          if (!res.destroyed) send(200, result);
          return;
        } finally { res.off("close", cancel); }
      }
      if (req.url === "/api/model-config" && req.method === "POST") {
        const value = await services.modelConfig.save(await body(req));
        services.llm.providers = config.providers;
        return send(200, value);
      }
      if (req.url === "/api/model-config/models" && req.method === "POST") {
        const value = await body(req);
        const result = await services.modelConfig.listModels(value.providerId);
        sessions.modelLimits.clear();
        return send(200, result);
      }
      if (req.url === "/api/model-config/test" && req.method === "POST") {
        const value = await body(req);
        return send(
          200,
          await services.modelConfig.testModel(
            value.modelId,
            value.detectDimensions === true,
          ),
        );
      }
      if (req.url === "/api/model-config/models/draft" && req.method === "POST") {
        const result = await services.modelConfig.listDraftModels(await body(req));
        // Refresh from saved connections on the next context read. Draft metadata
        // must never become an active model's capacity without saving its config.
        sessions.modelLimits.clear();
        return send(200, result);
      }
      if (req.url === "/api/model-config/probe" && req.method === "POST") {
        return send(
          200,
          await services.modelConfig.probeDraft(await body(req)),
        );
      }
      if (req.url === "/api/model-config/compatibility" && req.method === "POST") {
        const value = await body(req), cancellation = new AbortController();
        const cancel = () => { if (!res.writableEnded) cancellation.abort(); };
        res.once("close", cancel);
        try {
          const result = await services.modelConfig.probeCompatibility(value,
            AbortSignal.any([lifetime.signal, cancellation.signal]));
          if (!res.destroyed) return send(200, result);
          return;
        } finally { res.off("close", cancel); }
      }
      if (req.method === "GET" && req.url?.startsWith("/api/session?")) {
        const params = new URL(req.url, access.localUrl).searchParams;
        const id = params.get("id");
        if (!id) return send(400, { error: "请提供会话 ID" });
        // 不传分页参数时保持旧契约：最近 100 条的数组，旧调用方照旧能 rows.filter
        if (!params.has("limit") && !params.has("before"))
          return send(200, conversationRows(await memory.readSession(id)).slice(-100));
        const asked = Number(params.get("limit"));
        const limit =
          Number.isFinite(asked) && asked > 0
            ? Math.min(Math.floor(asked), 500)
            : 40;
        const cursor = Number(params.get("before"));
        const before = params.has("before") ? (Number.isFinite(cursor) ? Math.max(0, Math.floor(cursor)) : 0) : undefined;
        return send(200, await memory.readConversationPage(id, limit, before));
      }
      if (req.method === "GET" && req.url === "/api/status")
        return send(200, {
          core: "running",
          clock: clock(config.timezone),
          models: (config.models ?? config.providers).map((p: any) => ({
            id: p.id,
            model: p.model,
          })),
          persona: config.channels.web.persona,
          personaName: config.personas?.[config.channels.web.persona]?.name,
          permission:
            config.channels.web.permission ??
            config.personas?.[config.channels.web.persona]?.permission,
          memory: await memory.status(),
          ...await pluginView(async () => ({ plugins: runtime.list(), pluginPages: routes.pages() })),
          diagnostics: services.diagnostics?.status(),
        });
      if (req.method === "GET" && memoryUrl.pathname === "/api/media") {
        // 历史里的 [[img:路径]] 靠这里取图：只给允许根目录下的图片与语音。
        const raw = memoryUrl.searchParams.get("path") ?? "";
        if (!raw) return send(400, { error: "缺少 path" });
        const target = resolvePath(raw);
        const roots = [
          memoryRoot,
          resolvePath("plugins"),
          ...((config.web?.media_roots ?? []) as string[]).map((x) => resolvePath(x)),
        ];
        const allowed = roots.some((r) => target === r || target.startsWith(directoryPrefix(r)));
        if (!allowed) return send(403, { error: "路径不在允许范围" });
        // 上面只是字符串比较：符号链接和 junction 能把路径指到根之外。按真实路径再判一次。
        let real: string;
        try {
          real = await realpath(target);
        } catch {
          return send(404, { error: "文件不存在" });
        }
        const realRoots = await Promise.all(
          roots.map(async (root) => {
            try {
              return await realpath(root);
            } catch {
              return undefined;
            }
          }),
        );
        if (!realRoots.some((r) => r !== undefined && (real === r || real.startsWith(directoryPrefix(r)))))
          return send(403, { error: "路径不在允许范围" });
        const ext = real.slice(real.lastIndexOf(".")).toLowerCase();
        const types: Record<string, string> = {
          ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
          ".gif": "image/gif", ".webp": "image/webp",
          ".wav": "audio/wav", ".mp3": "audio/mpeg", ".ogg": "audio/ogg",
        };
        const type = types[ext];
        if (!type) return send(415, { error: "不支持的文件类型" });
        try {
          const buf = await readFile(real);
          res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
          res.end(buf);
        } catch {
          send(404, { error: "文件不存在" });
        }
        return;
      }
      if (req.method === "GET" && req.url === "/api/logs")
        return send(200, logger.lines);
      if (req.method === "POST" && req.url === "/api/plugin") {
        const data = await body(req);
        await runtime.action(data.id, data.action);
        return send(200, { ok: true });
      }
      if (await routes.serve(req.method!, memoryUrl.pathname, req, res)) return;
      send(404, { error: "接口不存在" });
    } catch (error: any) {
      if (error instanceof WebClientDisconnectedError) {
        logger.info("Web 客户端已断开");
        return;
      }
      logger.error("Web 请求失败", { error });
      if (res.destroyed) return;
      if (!res.headersSent)
        send(
          [400, 401, 404, 409, 413, 500, 502, 503].includes(error.status)
            ? error.status
            : 400,
          {
            error: error.message,
            ...(Array.isArray(error.rolledBack) ? { rolledBack: error.rolledBack } : {}),
          },
        );
      else res.end();
    }
  };
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
  const handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (
      services.hostStarting?.() || !access.allows(req) ||
      !authorized(req) ||
      !["/ws/logs", "/ws/chat"].includes(req.url ?? "")
    ) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) =>
      wss.emit("connection", ws, req),
    );
  };
  wss.on("connection", (ws: WebSocket, req: any) => {
    const send = (data: any) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
    };
    if (req.url === "/ws/logs") {
      let detached = false;
      const detach = () => {
        detached = true;
        logger.off("line", listener);
      };
      const fail = () => {
        if (detached) return;
        // Unsubscribe before reporting the error to this very log stream.
        detach();
        ws.terminate();
        logger.warn("日志 WebSocket 异常，已断开该连接");
      };
      const sent = (error?: Error) => { if (error && ws.readyState === WebSocket.OPEN) fail(); };
      const sendLine = (line: string) => {
        if (detached || ws.readyState !== WebSocket.OPEN) return;
        try { ws.send(JSON.stringify({ type: "log", line }), sent); }
        catch { fail(); }
      };
      const listener = (line: string) => {
        if (ws.bufferedAmount > 1024 * 1024) {
          detach();
          ws.close();
          return;
        }
        sendLine(line);
      };
      ws.on("error", fail);
      ws.once("close", detach);
      for (const line of logger.lines) {
        sendLine(line);
        if (detached) return;
      }
      logger.on("line", listener);
      return;
    }
    let busy = false;
    ws.on("message", async (raw) => {
      let data: any;
      try {
        data = JSON.parse(raw.toString());
      } catch {
        send({ type: "error", error: "请求不是合法 JSON" });
        return;
      }
      // 中途插话：本轮还在跑时并进当前回合，改方向不必等下一轮。
      // 它插不进已经发出去的那批工具调用，只在下次请求模型前生效。
      if (data.append) {
        // 只认发起时那一轮的 id。以前没有就退回「本会话当前轮」，
        // 结果是另一个窗口排队时它的补充被塞进别人的回合。
        const turnId = typeof data.turn === "string" && data.turn ? data.turn : "";
        const text = String(data.text ?? "");
        const messageId =
          typeof data.messageId === "string" && /^[A-Za-z0-9_-]{6,64}$/.test(data.messageId)
            ? data.messageId
            : "web_" + randomBytes(8).toString("hex");
        const inbox = turnId ? webInboxes.get(turnId) : undefined;
        // 没送进去的一律把原文带回去，界面据此恢复草稿——失败要看得见。
        if (!inbox) {
          send({ type: "append", status: "closed", messageId, text });
          return;
        }
        // 排队中的轮次还没有落盘通道：收下就等于答应了一件做不到的事。
        if (inbox.waitingForSession) {
          send({ type: "append", status: "closed", messageId, text, reason: "queued" });
          return;
        }
        try {
          const result = await inbox.append({
            messageId,
            text,
            receivedAt: new Date().toISOString(),
            timezone: timezone(config.timezone),
          });
          const entered = result.status === "accepted" || result.status === "duplicate";
          send({ type: "append", status: result.status, messageId, ...(!entered && { text }) });
        } catch (error: any) {
          send({ type: "append", status: "rejected", messageId, text, error: error?.message ?? "补充失败" });
        }
        return;
      }
      if (busy) {
        send({ type: "error", error: "正在回复，请稍候" });
        return;
      }
      busy = true;
      // 这一轮有没有交给会话：交出去之后历史可能已经写入、模型也可能已经跑过工具，
      // 界面就不能再把它当成“没发出去”退回输入框。勘 2026-12-08
      let entered = false;
      try {
        if (data.expectedSession !== undefined &&
          (data.session !== data.expectedSession || data.expectedSession !== await sessions.current({}, lifetime.signal)))
          throw Error("当前会话已在其他窗口切换，请刷新后重试");
        const images = await saveUploads(data.session, data.images);
        // 图落盘了，但这一轮还没算真正开始。清理的界是「用户消息有没有落库」，
        // 见下面 catch：落库之后不许擦。
        const dropUploads = async () => {
          await Promise.all(
            images.map((image) => rm(resolvePath(image.path), { force: true }).catch((error) => {
              logger.warn("清理网页上传图片失败", { path: image.path, error });
            })),
          );
        };
        let inbox: TurnInput | undefined;
        let turnId: string | undefined;
        try {
          const typed = String(data.text ?? "");
          // 图片既落盘，也把路径写进本条文本：历史重开时仍看得到图，模型那头另有 image_url。
          const marked = images.length
            ? [typed.trim(), ...images.map((image) => "[[img:" + image.path + "]]")].filter(Boolean).join("\n")
            : typed;
          inbox = new TurnInput({
            messageId: typeof data.clientMessageId === "string" && /^web_[A-Za-z0-9_-]{4,40}$/.test(data.clientMessageId)
              ? data.clientMessageId
              : "web_" + randomBytes(8).toString("hex"),
            text: marked,
            receivedAt: new Date().toISOString(),
            timezone: timezone(config.timezone),
          }, lifetime.signal, randomUUID());
          // 被丢弃的那段回复要能从界面上撤掉
          inbox.setResetHandler(() => send({ type: "reset" }));
          turnId = "t_" + randomBytes(8).toString("hex");
          webInboxes.set(turnId, inbox);
          send({ type: "started", turn: turnId });
          entered = true;
          await channels.web(
            data.session,
            marked,
            (text: string) => send({ type: "chunk", text }),
            (context: any) => send({ type: "context", ...context }),
            typeof data.persona === "string" ? data.persona : undefined,
            images.map((image) => ({ mimeType: image.mimeType, data: image.data })),
            inbox,
            (text: string, round: number, replace?: boolean) => send({
              type: "reasoning", turn: turnId, round, text, ...(replace && { replace: true }),
            }),
          );
        } catch (error) {
          // 界是「用户消息有没有落库」，不是「模型有没有回话」：落库之后历史里
          // 那行 [[img:]] 还指着文件，擦掉就成了断链；没落库才是没人引用的孤儿。
          // 落库结果不明时（uploadsKept）按已落库处理——宁可留孤儿图，不能断链。
          const orphan = !inbox || (!inbox.persisted(inbox.messageId) && !inbox.uploadsKept);
          if (orphan) await dropUploads();
          throw error;
        } finally {
          inbox?.closeInput();
          if (turnId) webInboxes.delete(turnId);
        }
        send({ type: "done", messageId: inbox.assistantMessageId, clientMessageId: inbox.messageId });
      } catch (error: any) {
        logger.error("聊天失败", { error, entered });
        send({
          type: "error",
          // 已经交出去的轮次不再说“没发出去”：历史里可能已经有这一条，
          // 工具也可能已经跑过。前端按 entered 决定要不要把原文退回输入框。
          error: (entered ? "回复中断：" : "发送失败：") + error.message + "。请查看日志后再决定是否重发。",
          entered,
        });
      } finally {
        busy = false;
      }
    });
    ws.on("error", (error) => logger.warn("WebSocket 错误", { error }));
  });
  const access = new ConsoleAccess(config.web, services.modelConfig,
    () => createServer(handleRequest).on("upgrade", handleUpgrade),
    () => {
      tokens.clear();
      resetTransfers();
      for (const ws of wss.clients) ws.terminate();
    });
  const warning = await access.start();
  logger.info("Web 监听", { url: access.localUrl.replace(/\/$/, ""), ...(warning && { warning }) });
  return {
    get server() { return access.server; },
    wss,
    page: (path: string, handler: any) => register("GET", path, handler),
    api: (path: string, handler: any) => register("POST", path, handler),
    registerPlugin: (...args: Parameters<PluginWebRegistry["register"]>) => routes.register(...args),
    pages: () => routes.pages(),
    async close() {
      lifetime.abort(Error("核心正在关闭"));
      resetTransfers();
      const handlers = routes.close();
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      await Promise.all([handlers, access.close(Boolean(services.hostStarting?.()))]);
    },
  };
}
