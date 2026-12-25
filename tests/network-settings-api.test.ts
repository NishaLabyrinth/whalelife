/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { temporaryDirectory } from "./temporary-directory.ts";
import { boot } from "../core/index.ts";
import { Logger } from "../core/logger.ts";
import { startWeb } from "../core/web.ts";
import { configureNetworkProxy, dispatcherFor } from "../core/network-proxy.ts";
import { configureDownloadSources, downloadCandidates } from "../core/download-sources.ts";

function rawGet(port: number, path: string, cookie: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: "127.0.0.1", port, path, method: "GET", headers: { Cookie: cookie } }, response => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
    request.end();
  });
}

test("the console toggles the outbound proxy, tests the connection and relays the store catalogue", async () => {
  const logger = new Logger(await temporaryDirectory("whale-network-api-"));
  const store = {
    revision: "rev-1",
    settings: { enabled: false, url: "", no_proxy: "" },
    snapshot() { return { revision: this.revision }; },
    networkSettings() { return { revision: this.revision, settings: { ...this.settings } }; },
    async setNetworkSettings(revision: string, next: { enabled: boolean; url: string; no_proxy: string }) {
      assert.equal(revision, this.revision);
      this.revision = "rev-2";
      this.settings = { ...next };
      return this.networkSettings();
    },
  };
  const config = {
    // 端口交给系统分配，避免与其它并行测试文件抢固定端口。
    web: { host: "127.0.0.1", port: 0, password: "test-password" },
    providers: [],
    channels: { web: { persona: "test", permission: "off" } },
    network: { enabled: false },
  };
  const app = await startWeb(config, {
    logger,
    memory: { status: async () => ({ files: 0 }) },
    sessions: { chat: async () => ({}), current: async () => "s1" },
    modelConfig: store,
  }, { list: () => [] });
  const port = (app.server.address() as { port: number }).port;
  const base = "http://127.0.0.1:" + port;
  try {
    const login = await fetch(base + "/api/login", { method: "POST", body: JSON.stringify({ password: "test-password" }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    // 新 UI 模块必须在 /ui/ 白名单里，否则浏览器 import 会 404 并拖垮整个 views.js。
    const asset = await rawGet(port, "/ui/network-settings.js", cookie);
    assert.equal(asset.status, 200);
    assert.match(asset.body, /networkSettingsContent/);
    const json = async (path: string, body?: unknown) => {
      const response = await fetch(base + path, body === undefined
        ? { headers: { Cookie: cookie } }
        : { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, value: await response.json() as any };
    };
    const initial = await json("/api/network");
    assert.equal(initial.status, 200);
    assert.equal(initial.value.settings.enabled, false);
    assert.equal(initial.value.effective.enabled, false);

    // 开启指向关闭端口的代理：生效来源应立刻变为界面配置。
    const saved = await json("/api/network", { revision: "rev-1", enabled: true, url: "127.0.0.1:9", no_proxy: "127.0.0.1,localhost" });
    assert.equal(saved.status, 200);
    assert.equal(saved.value.effective.enabled, true);
    assert.equal(saved.value.effective.source, "settings");
    assert.equal(saved.value.effective.url, "http://127.0.0.1:9");

    // 测试按钮：代理不可用时应返回失败而不是抛错，且标注为经代理。
    const tested = await json("/api/network/test", {});
    assert.equal(tested.status, 200);
    assert.equal(tested.value.ok, false);
    assert.equal(tested.value.mode, "proxy");
    assert.ok(tested.value.error);

    // 带认证信息的代理地址被拒绝（沿用模型连接的代理限制），整个响应都不出现凭据。
    const rejected = await json("/api/network", { revision: "rev-2", enabled: true, url: "http://fake-user:fake-pass@127.0.0.1:9", no_proxy: "" });
    assert.equal(rejected.status, 400);
    assert.match(String(rejected.value.error), /不可包含凭据/);
    assert.doesNotMatch(JSON.stringify(rejected.value), /fake-user|fake-pass/);
    // 原设置与生效配置保持不变。
    const afterReject = await json("/api/network");
    assert.equal(afterReject.value.revision, "rev-2");
    assert.equal(afterReject.value.settings.url, "127.0.0.1:9");
    assert.equal(afterReject.value.effective.url, "http://127.0.0.1:9");
    assert.doesNotMatch(JSON.stringify(afterReject.value), /fake-user|fake-pass/);

    // 测试按钮使用当前输入（可能尚未保存），并按目标地址实际路线回报。
    const originalFetch = globalThis.fetch;
    const seen: any[] = [];
    globalThis.fetch = (async (target: any, init: any) => {
      if (String(target).startsWith(base)) return originalFetch(target, init);
      seen.push({ target: String(target), dispatcher: init?.dispatcher });
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    try {
      // NO_PROXY 命中 github.com：实际直连。
      const bypassed = await json("/api/network/test", { enabled: true, url: "http://127.0.0.1:9", no_proxy: "github.com" });
      assert.equal(bypassed.status, 200);
      assert.equal(bypassed.value.mode, "direct");
      assert.equal(bypassed.value.proxy, "");
      assert.equal(seen.at(-1).dispatcher, undefined);
      // 未命中：经代理。
      const proxied = await json("/api/network/test", { enabled: true, url: "http://127.0.0.1:9", no_proxy: "" });
      assert.equal(proxied.value.mode, "proxy");
      assert.equal(proxied.value.proxy, "http://127.0.0.1:9");
      assert.notEqual(seen.at(-1).dispatcher, undefined);
      // 候选关闭时按直连测试。
      const off = await json("/api/network/test", { enabled: false, url: "", no_proxy: "" });
      assert.equal(off.value.mode, "direct");
    } finally {
      globalThis.fetch = originalFetch;
    }

    // 商店目录由服务端转发：把上游 fetch 换成固定响应，浏览器端只连本机。
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ official: [], community: [] }),
      { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    try {
      // 没带登录 Cookie 时接口 401——所以前端必须用同源凭据请求（credentials: same-origin）。
      const anonymous = await rawGet(port, "/api/market-catalog", "");
      assert.equal(anonymous.status, 401);
      const catalog = await rawGet(port, "/api/market-catalog", cookie);
      assert.equal(catalog.status, 200);
      assert.deepEqual(JSON.parse(catalog.body), { official: [], community: [] });
    } finally {
      globalThis.fetch = original;
    }
  } finally {
    await app.close();
    configureNetworkProxy(undefined, {});
    configureDownloadSources({ download_mode: "github" });
  }
});

async function bootWithNetwork(root: string, settings: Record<string, unknown>) {
  const file = join(root, "config/config.json");
  await mkdir(join(root, "config"));
  await writeFile(file, JSON.stringify({
    web: { host: "127.0.0.1", port: 0, open_browser_on_start: false }, log: { level: "error" },
    providers: [{ id: "test", base_url: "https://unused.invalid/v1", api_key: "" }],
    models: [{ id: "chat", name: "Test", provider: "test", model: "test", type: "chat", enabled: true, context_window: 32000 }],
    model_bindings: { chat: "chat" }, memory: { root: "memory" },
    personas: { test: { name: "Test", file: "memory/test.md", permission: "off" } },
    channels: { web: { persona: "test", permission: "off" } },
    network: settings,
  }));
  const app = await boot(root);
  const base = "http://127.0.0.1:" + (app.web.server.address() as { port: number }).port;
  const login = await fetch(base + "/api/login", { method: "POST", body: "{}" });
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const network = async (body?: unknown, status = 200) => {
    const response = await fetch(base + "/api/network", {
      method: body ? "POST" : "GET", headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, status);
    assert.doesNotMatch(JSON.stringify(result), /fake-user|fake-pass/);
    return result;
  };
  return { app, network };
}

test("下载源独立保存并即时生效，兼容旧代理设置，错误或过期提交不改动当前配置", async t => {
  const root = await temporaryDirectory("whale-download-settings-");
  const file = join(root, "config/config.json");
  const release = new URL("https://github.com/author/sample/releases/download/v1.0.0/sample.wlpkg.gz");
  const candidates = () => downloadCandidates(release).map(url => url.href);
  const proxy = "http://fake-user:fake-pass@127.0.0.1:9";
  let app: any;
  t.after(async () => {
    await app?.close();
    configureNetworkProxy(undefined, {});
    configureDownloadSources({ download_mode: "github" });
  });
  const setup = await bootWithNetwork(root, { enabled: false, url: proxy, no_proxy: ".example.net", other: "kept" });
  app = setup.app;
  const { network } = setup;
  const first = await network();
  assert.equal(first.settings.download_mode, "multi");
  assert.equal(first.settings.enabled, false);
  assert.equal(first.settings.url, "http://***@127.0.0.1:9");
  assert.equal(first.invalidProxy, true);
  assert.equal(first.effective.enabled, false);
  const defaults = ["https://gh-proxy.org/" + release.href, "https://ghfast.top/" + release.href, release.href];
  assert.deepEqual(candidates(), defaults);
  const legacy = await network({ revision: first.revision, download_mode: "auto" });
  assert.deepEqual(candidates(), [release.href, defaults[0]]);
  const multi = await network({ revision: legacy.revision, download_mode: "multi" });
  assert.deepEqual(candidates(), defaults);
  const mode = await network({ revision: multi.revision, download_mode: "mirror" });
  assert.equal(mode.settings.enabled, false);
  assert.equal(candidates()[1], release.href);
  assert.equal(JSON.parse(await readFile(file, "utf8")).network.url, proxy);
  await network({ revision: mode.revision, enabled: true, url: first.settings.url }, 400);
  await network({ revision: mode.revision, enabled: false, url: proxy }, 400);
  const replacement = "http://127.0.0.1:9";
  const enabled = await network({ revision: mode.revision, enabled: true, url: replacement, no_proxy: ".example.net" });
  assert.equal(enabled.invalidProxy, undefined);
  assert.equal(enabled.settings.download_mode, "mirror");
  const dispatcher = dispatcherFor(release);
  assert.ok(dispatcher);
  const custom = await network({ revision: enabled.revision, download_mode: "custom", mirror_url: "https://mirror.example.com/{url}" });
  assert.equal(dispatcherFor(release), dispatcher);
  assert.deepEqual(candidates(), ["https://mirror.example.com/" + release.href, release.href]);
  const stored = JSON.parse(await readFile(file, "utf8")).network;
  assert.deepEqual(stored, { enabled: true, url: replacement, no_proxy: ".example.net", other: "kept",
    download_mode: "custom", mirror_url: "https://mirror.example.com/{url}" });
  await network({ revision: first.revision, download_mode: "auto" }, 409);
  for (const input of [{ download_mode: "unknown" }, { mirror_url: "" }, { mirror_url: "http://mirror.example.com" },
    { mirror_url: "https://fake-user:fake-pass@mirror.example.com" }])
    await network({ revision: custom.revision, enabled: false, ...input }, 400);
  assert.equal((await network()).revision, custom.revision);
  assert.equal(dispatcherFor(release), dispatcher);
  assert.equal(candidates()[0], "https://mirror.example.com/" + release.href);
  const github = await network({ revision: custom.revision, download_mode: "github" });
  assert.deepEqual(candidates(), [release.href]);
  assert.equal(github.settings.mirror_url, stored.mirror_url);
  await network({ revision: github.revision, download_mode: "custom", mirror_url: "https://mirror.example.com/files/" });
  await app.close();
  configureDownloadSources({ download_mode: "auto" });
  app = await boot(root);
  assert.deepEqual(candidates(), ["https://mirror.example.com/files" + release.pathname, release.href]);
  await app.close();
  const disk = JSON.parse(await readFile(file, "utf8"));
  const before = disk.network;
  disk.network = { download_mode: "auto" };
  await writeFile(file, JSON.stringify(disk));
  app = await boot(root);
  assert.deepEqual(candidates(), [release.href, defaults[0]]);
  const snapshot = app.modelConfig.networkSettings();
  await app.modelConfig.setNetworkSettings(snapshot.revision, snapshot.settings);
  assert.equal(JSON.parse(await readFile(file, "utf8")).network.download_mode, "auto");
  await app.close();
  disk.network = before;
  disk.network.mirror_url = "https://fake-user:fake-pass@mirror.example.com";
  await writeFile(file, JSON.stringify(disk));
  app = await boot(root);
  assert.deepEqual(candidates(), [release.href]);
  assert.equal(app.modelConfig.networkSettings().settings.mirror_url, "");
});

test("升级后只改下载源不会把旧认证地址当成启用环境代理的空地址", async t => {
  const root = await temporaryDirectory("whale-network-legacy-");
  const file = join(root, "config/config.json");
  const old = "http://fake-user:fake-pass@127.0.0.1:9";
  const env = process.env.HTTPS_PROXY;
  process.env.HTTPS_PROXY = "http://127.0.0.1:8111";
  let app: Awaited<ReturnType<typeof boot>> | undefined;
  t.after(async () => {
    if (env === undefined) delete process.env.HTTPS_PROXY;
    else process.env.HTTPS_PROXY = env;
    await app?.close();
    configureNetworkProxy(undefined, {});
    configureDownloadSources({ download_mode: "github" });
  });
  const setup = await bootWithNetwork(root, { enabled: true, url: old, download_mode: "github" });
  app = setup.app;
  const { network } = setup;
  const first = await network();
  assert.equal(first.invalidProxy, true);
  assert.equal(first.effective.enabled, false);
  const saved = await network({ revision: first.revision, ...first.settings, download_mode: "multi" });
  assert.equal(saved.effective.enabled, false);
  assert.equal(saved.settings.download_mode, "multi");
  assert.equal(JSON.parse(await readFile(file, "utf8")).network.url, old);
  const cleared = await network({ revision: saved.revision, url: "" });
  assert.equal(cleared.effective.source, "env");
  assert.equal(cleared.effective.url, "http://127.0.0.1:8111");
  assert.equal(JSON.parse(await readFile(file, "utf8")).network.url, "");
});

test("the settings panel renders the proxy switch, address fields and a connection test", async () => {
  const mod: any = await import(new URL("../core/ui/network-settings.js", import.meta.url).href);
  // 折叠态（含读取中）面板内容为空，只由视图层渲染标题卡。
  assert.equal(mod.networkSettingsContent({ networkSettings: undefined }), "");
  const data = {
    revision: "rev-1",
    settings: { enabled: true, url: "http://127.0.0.1:7890", no_proxy: "127.0.0.1" },
    effective: { enabled: true, source: "settings", url: "http://127.0.0.1:7890", noProxy: ["127.0.0.1"] },
  };
  // 默认折叠：面板内容为空，整块只剩标题栏（由视图层渲染），不出现任何按钮行。
  const collapsed = mod.networkSettingsContent({ networkSettings: { data } });
  assert.equal(collapsed, "");
  const html = mod.networkSettingsContent({
    networkSettings: {
      expanded: true,
      data,
      result: { ok: true, url: "https://github.com", status: 200, ms: 321, mode: "proxy" },
    },
  });
  assert.doesNotMatch(html, />出网代理</);
  assert.match(html, /id="network-proxy-enabled"[^>]*checked/);
  assert.match(html, /id="network-proxy-url"[^>]*value="http:\/\/127\.0\.0\.1:7890"/);
  assert.match(html, /id="network-proxy-no-proxy"/);
  assert.match(html, /<option value="multi" selected/);
  assert.match(html, /gh-proxy\.org.*ghfast\.top.*GitHub/);
  assert.match(html, /<option value="auto">GitHub 优先/);
  assert.match(html, /<option value="github"/);
  assert.match(html, /<option value="mirror"/);
  assert.match(html, /id="network-mirror-url"[^>]*hidden/);
  const custom = mod.networkSettingsContent({ networkSettings: {
    expanded: true, data: { settings: { enabled: false, download_mode: "custom", mirror_url: "https://mirror.example.com/{url}" } },
  } });
  assert.match(custom, /<option value="custom" selected/);
  assert.doesNotMatch(custom, /ghfast\.top/);
  assert.doesNotMatch(custom, /id="network-download-mode"[^>]*disabled/);
  assert.match(custom, /id="network-mirror-url"[^>]*value="https:\/\/mirror.example.com\/\{url\}"/);
  assert.doesNotMatch(custom, /id="network-mirror-url"[^>]*(?:hidden|disabled)/);
  assert.match(custom, /公开下载路径.*摘要校验.*模型请求和凭据/);
  assert.match(html, /id="network-proxy-no-proxy"/);
  assert.match(html, /id="network-direct-fallback"/);
  assert.doesNotMatch(html, /id="network-direct-fallback"[^>]*checked/);
  assert.match(html, /data-proxy-save/);
  assert.match(html, /data-proxy-test/);
  // 展开态只保留操作说明，不再显示「当前：环境变量：…」这类状态文本。
  assert.doesNotMatch(html, /当前：/);
  assert.doesNotMatch(html, /环境变量：/);
  assert.match(html, /HTTP 200.*321 ms.*经代理/);
  assert.doesNotMatch(html, /data-proxy-toggle/);
  // 说明里写清影响范围包含未单独设置代理的模型请求。
  assert.match(html, /模型请求/);
  // 关闭态说明默认直连，且不读取环境变量里的代理。
  const off = mod.networkSettingsContent({ networkSettings: { expanded: true,
    data: { ...data, settings: { enabled: false, url: "", no_proxy: "" } } } });
  assert.match(off, /默认关闭/);
  assert.match(off, /不读取环境变量/);
  // 未保存的输入优先显示，测试或保存失败后不会被刷掉。
  const draft = mod.networkSettingsContent({ networkSettings: { expanded: true, data,
    draft: { enabled: true, url: "http://10.0.0.9:8080", no_proxy: "" } } });
  assert.match(draft, /id="network-proxy-url"[^>]*value="http:\/\/10\.0\.0\.9:8080"/);
  assert.doesNotMatch(draft, /id="network-proxy-url"[^>]*value="http:\/\/127\.0\.0\.1:7890"/);
  // 测试结果按目标实际路线显示，并标注「尚未保存」。
  const direct = mod.networkSettingsContent({ networkSettings: { expanded: true, data,
    draft: { enabled: true, url: "http://10.0.0.9:8080", no_proxy: "github.com" },
    result: { ok: true, url: "https://github.com", status: 200, ms: 12, mode: "direct", proxy: "" } } });
  assert.match(direct, /直连/);
  assert.match(direct, /按当前填写，尚未保存/);
  const proxied = mod.networkSettingsContent({ networkSettings: { expanded: true, data,
    result: { ok: true, url: "https://github.com", status: 200, ms: 12, mode: "proxy", proxy: "http://127.0.0.1:7890" } } });
  assert.match(proxied, /经代理 http:\/\/127\.0\.0\.1:7890/);
});

test("单独勾选直连回退计入未保存草稿，并随网络设置提交", async t => {
  const ui = await import(new URL("../core/ui/network-settings.js", import.meta.url).href);
  const settings = { enabled: true, url: "http://127.0.0.1:9", no_proxy: "", download_mode: "github", direct_fallback: false };
  const posts: any[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    if (init.body) posts.push(JSON.parse(String(init.body)));
    if (path.endsWith("/test")) return Response.json({ ok: false, mode: "proxy", ms: 2 });
    return Response.json({ revision: "r1", settings: { ...settings, ...posts.at(-1) } });
  });
  const handlers: Record<string, () => Promise<void>> = {};
  const fields: Record<string, any> = {
    "#network-direct-fallback": { checked: false }, "#network-proxy-enabled": { checked: true, addEventListener() {} },
    "#network-download-mode": { value: "github", addEventListener() {} }, "#network-proxy-url": { value: settings.url },
    "#network-mirror-url": { value: "" }, "#network-proxy-no-proxy": { value: "" },
  };
  for (const id of ["[data-proxy-test]", "[data-proxy-save]"])
    fields[id] = { addEventListener: (_: string, fn: () => Promise<void>) => { handlers[id] = fn; } };
  const panel = { innerHTML: "", closest: () => null, querySelector: (s: string) => fields[s] };
  const app = { content: { querySelector: () => panel }, networkSettings: { expanded: true }, toast() {} };
  await ui.bindNetworkSettings(app);
  fields["#network-direct-fallback"].checked = true;
  await handlers["[data-proxy-test]"]();
  assert.match(panel.innerHTML, /按当前填写，尚未保存/);
  assert.match(panel.innerHTML, /id="network-direct-fallback"[^>]*checked/);
  assert.equal(Object.hasOwn(posts[0], "direct_fallback"), false);
  await handlers["[data-proxy-save]"]();
  assert.deepEqual(posts[1], { revision: "r1", ...settings, direct_fallback: true });
  assert.match(panel.innerHTML, /id="network-direct-fallback"[^>]*checked/);
});

test("直连回退开关默认关闭，单独保存即时生效，旧配置不自动开启", async t => {
  const root = await temporaryDirectory("whale-direct-fallback-");
  const file = join(root, "config/config.json");
  let app: any;
  t.after(async () => {
    await app?.close();
    configureNetworkProxy(undefined, {});
    configureDownloadSources({ download_mode: "github" });
  });
  const setup = await bootWithNetwork(root, { enabled: true, url: "http://127.0.0.1:9" });
  app = setup.app;
  const { network } = setup;
  const first = await network();
  assert.equal(first.settings.direct_fallback, false);
  assert.equal(first.effective.directFallback, false);
  assert.equal(Object.hasOwn(JSON.parse(await readFile(file, "utf8")).network, "direct_fallback"), false);
  const legacy = await network({ revision: first.revision, no_proxy: "old.example", direct_fallback: false });
  assert.equal(Object.hasOwn(JSON.parse(await readFile(file, "utf8")).network, "direct_fallback"), false);
  const on = await network({ revision: legacy.revision, direct_fallback: true });
  assert.equal(on.settings.direct_fallback, true);
  assert.equal(on.effective.directFallback, true);
  assert.equal(JSON.parse(await readFile(file, "utf8")).network.direct_fallback, true);
  const off = await network({ revision: on.revision, direct_fallback: false });
  assert.equal(off.settings.direct_fallback, false);
  assert.equal(off.effective.directFallback, false);
  assert.equal(JSON.parse(await readFile(file, "utf8")).network.direct_fallback, false);
  await network({ revision: off.revision, direct_fallback: "yes" }, 400);
  assert.equal((await network()).settings.direct_fallback, false);
});

test("配置在运行期间被外部改为关闭后，控制台保存关闭会真正关掉回退直连", async t => {
  const root = await temporaryDirectory("whale-direct-fallback-external-");
  const file = join(root, "config/config.json");
  let app: any;
  t.after(async () => {
    await app?.close();
    configureNetworkProxy(undefined, {});
    configureDownloadSources({ download_mode: "github" });
  });
  const setup = await bootWithNetwork(root, { enabled: true, url: "http://127.0.0.1:9", download_mode: "github", direct_fallback: true });
  app = setup.app;
  const { network } = setup;
  const first = await network();
  assert.equal(first.effective.directFallback, true);

  // 观察实际请求走向：带分发器的算走代理，没有分发器的是直连。只在这两次调用期间替换 fetch。
  const calls: { url: string; direct: boolean }[] = [];
  const original = globalThis.fetch;
  const withMock = async <T>(fn: () => Promise<T>): Promise<T> => {
    calls.length = 0;
    globalThis.fetch = (async (input: any, init: any) => {
      calls.push({ url: String(input), direct: init?.dispatcher === undefined });
      if (init?.dispatcher) {
        const error = new TypeError("fetch failed");
        (error as any).cause = { code: "ECONNREFUSED" };
        throw error;
      }
      return new Response("ok");
    }) as typeof fetch;
    try { return await fn(); } finally { globalThis.fetch = original; }
  };
  const { networkFetch } = await import("../core/network-proxy.ts");
  const url = "https://public.example/pkg.tgz";

  // 保存前：运行值仍是「开」，代理拒连后确实直连了一次
  assert.equal(await withMock(async () => (await networkFetch(url, {}, "public-download")).text()), "ok");
  assert.deepEqual(calls, [{ url, direct: false }, { url, direct: true }]);

  // 运行期间外部把盘上的开关改成关闭；控制台重新打开看到的是关闭，再点保存。
  const disk = JSON.parse(await readFile(file, "utf8"));
  disk.network.direct_fallback = false;
  await writeFile(file, JSON.stringify(disk));
  const seen = await network();
  assert.equal(seen.settings.direct_fallback, false);
  assert.equal(seen.effective.directFallback, true); // 保存前：盘上已关，运行中的仍是旧值
  const saved = await network({ revision: seen.revision, direct_fallback: false });
  assert.equal(saved.settings.direct_fallback, false);
  assert.equal(saved.effective.directFallback, false);
  assert.equal(JSON.parse(await readFile(file, "utf8")).network.direct_fallback, false);

  // 保存后：同样一次公开下载只试了代理，没有再直连
  await assert.rejects(() => withMock(() => networkFetch(url, {}, "public-download")));
  assert.deepEqual(calls, [{ url, direct: false }]);
});

test("设置整体应用不了时，用户明确关闭的回退直连仍会停，并报错说明当前状态", async t => {
  const root = await temporaryDirectory("whale-direct-fallback-unapplied-");
  const file = join(root, "config/config.json");
  // 地址留空表示用环境变量代理：先清掉，才能走到「开着代理却没有可用地址」这一支。
  const envNames = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"];
  const savedEnv = new Map(envNames.map(name => [name, process.env[name]]));
  for (const name of envNames) delete process.env[name];
  let app: any;
  t.after(async () => {
    for (const [name, value] of savedEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await app?.close();
    configureNetworkProxy(undefined, {});
    configureDownloadSources({ download_mode: "github" });
  });
  const setup = await bootWithNetwork(root, { enabled: true, url: "http://127.0.0.1:9", download_mode: "github", direct_fallback: true });
  app = setup.app;
  const { network } = setup;
  const first = await network();
  assert.equal(first.effective.directFallback, true);

  // 进程运行期间外部改盘：保持启用，把地址清空、回退关掉。重新打开控制台看到的就是这一份。
  const disk = JSON.parse(await readFile(file, "utf8"));
  disk.network.url = "";
  disk.network.direct_fallback = false;
  await writeFile(file, JSON.stringify(disk));
  const seen = await network();
  assert.equal(seen.settings.direct_fallback, false);
  assert.equal(seen.settings.url, "");
  assert.equal(seen.effective.directFallback, true); // 保存前：运行中的仍是旧值

  // 不改字段直接保存：这份设置整体应用不了（开着代理却没有地址），要报错并说明当前状态；
  // 而用户明确关掉的回退直连必须立刻停。
  const rejected = await network({ revision: seen.revision, direct_fallback: false }, 400);
  assert.match(rejected.error, /代理设置未生效/);
  assert.match(rejected.error, /直连回退已关闭/);
  const after = await network();
  assert.equal(after.effective.directFallback, false);

  // 实际请求：公开下载只试代理，不再直连。
  const calls: boolean[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: any, init: any) => {
    calls.push(init?.dispatcher === undefined);
    const error = new TypeError("fetch failed");
    (error as any).cause = { code: "ECONNREFUSED" };
    throw error;
  }) as typeof fetch;
  const { networkFetch } = await import("../core/network-proxy.ts");
  try {
    await assert.rejects(() => networkFetch("https://public.example/pkg.tgz", {}, "public-download"));
  } finally { globalThis.fetch = original; }
  assert.deepEqual(calls, [false]);
});

test("运行中仍有代理时，磁盘上被改到应用不了的设置原样保存会报错，而不是回「已保存」", async t => {
  const root = await temporaryDirectory("whale-direct-fallback-unappliable-");
  const file = join(root, "config/config.json");
  const envNames = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"];
  const savedEnv = new Map(envNames.map(name => [name, process.env[name]]));
  for (const name of envNames) delete process.env[name];
  let app: any;
  t.after(async () => {
    for (const [name, value] of savedEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await app?.close();
    configureNetworkProxy(undefined, {});
    configureDownloadSources({ download_mode: "github" });
  });
  const setup = await bootWithNetwork(root, { enabled: true, url: "http://127.0.0.1:9", download_mode: "github", direct_fallback: true });
  app = setup.app;
  const { network } = setup;
  const first = await network();
  assert.equal(first.effective.enabled, true);
  assert.equal(first.effective.directFallback, true);

  // 运行期间外部改盘：地址清空（开着代理却没有可用地址 → 整体应用不了），回退开关没动。
  const disk = JSON.parse(await readFile(file, "utf8"));
  disk.network.url = "";
  await writeFile(file, JSON.stringify(disk));
  const seen = await network();
  assert.equal(seen.settings.url, "");
  assert.equal(seen.settings.direct_fallback, true);
  assert.equal(seen.effective.url, "http://127.0.0.1:9"); // 运行中仍是旧代理

  // 原样保存：不能回 200「已保存」而运行值原样不动；应报错，运行状态不变。
  const rejected = await network({ revision: seen.revision, url: "", direct_fallback: true }, 400);
  assert.match(rejected.error, /代理设置未生效/);
  const after = await network();
  assert.equal(after.effective.url, "http://127.0.0.1:9");
  assert.equal(after.effective.directFallback, true);
});

test("关闭直连回退没保存成功时，报错说明只是当前运行中临时关闭", async t => {
  const root = await temporaryDirectory("whale-direct-fallback-unsaved-");
  const envNames = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"];
  const savedEnv = new Map(envNames.map(name => [name, process.env[name]]));
  for (const name of envNames) delete process.env[name];
  let app: any;
  t.after(async () => {
    for (const [name, value] of savedEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await app?.close();
    configureNetworkProxy(undefined, {});
    configureDownloadSources({ download_mode: "github" });
  });
  const setup = await bootWithNetwork(root, { enabled: true, url: "http://127.0.0.1:9", download_mode: "github", direct_fallback: true });
  app = setup.app;
  const { network } = setup;
  const first = await network();
  assert.equal(first.effective.directFallback, true);

  // 控制台里清空地址并取消回退勾选：这份设置应用不了、保存被拒；磁盘上的回退仍然开着。
  const rejected = await network({ revision: first.revision, url: "", direct_fallback: false }, 400);
  assert.match(rejected.error, /代理设置未生效/);
  assert.match(rejected.error, /直连回退已关闭/);
  assert.match(rejected.error, /本次设置未保存。直连回退仅在当前运行中临时关闭，重启或重新保存网络设置后可能恢复/);
  const after = await network();
  assert.equal(after.settings.direct_fallback, true);
  assert.equal(after.effective.directFallback, false);

  // 同一个输入再保存一次：上一回已经把运行中的回退关掉了，提醒不能因此消失。
  const again = await network({ revision: after.revision, url: "", direct_fallback: false }, 400);
  assert.match(again.error, /直连回退已关闭/);
  assert.match(again.error, /本次设置未保存。直连回退仅在当前运行中临时关闭，重启或重新保存网络设置后可能恢复/);
  // 换一个格式无效的地址也一样，原始的地址错误照旧。
  const badAddress = await network({ revision: after.revision, url: "http://127.0.0.1:99999", direct_fallback: false }, 400);
  assert.match(badAddress.error, /代理/);
  assert.match(badAddress.error, /本次设置未保存。直连回退仅在当前运行中临时关闭/);
  assert.equal((await network()).settings.direct_fallback, true);
  assert.equal((await network()).effective.directFallback, false);

  // 把地址改对再保存关闭，这次才真正写进磁盘。
  const saved = await network({ revision: after.revision, url: "http://127.0.0.1:9", direct_fallback: false });
  assert.equal(saved.settings.direct_fallback, false);
  assert.equal(saved.effective.directFallback, false);
  // 磁盘已经关掉了：再失败就不用再说「临时关闭、重启后可能恢复」。
  const laterBad = await network({ revision: saved.revision, url: "", direct_fallback: false }, 400);
  assert.match(laterBad.error, /代理设置未生效/);
  assert.doesNotMatch(laterBad.error, /临时关闭/);
});


test("下载源写错或地址过长导致整份设置存不了时，也先把运行中的直连回退停掉并说清", async t => {
  const root = await temporaryDirectory("whale-direct-fallback-other-400-");
  const envNames = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"];
  const savedEnv = new Map(envNames.map(name => [name, process.env[name]]));
  for (const name of envNames) delete process.env[name];
  let app: any;
  t.after(async () => {
    for (const [name, value] of savedEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await app?.close();
    configureNetworkProxy(undefined, {});
    configureDownloadSources({ download_mode: "github" });
  });
  const setup = await bootWithNetwork(root, { enabled: true, url: "http://127.0.0.1:9", download_mode: "github", direct_fallback: true });
  app = setup.app;
  const { network } = setup;
  const first = await network();
  assert.equal(first.effective.directFallback, true);

  // 下载源写错（自定义却没填镜像地址）：整份设置存不进去，回退也得先停并说明只是临时关闭。
  const badDownload = await network({ revision: first.revision, direct_fallback: false, download_mode: "custom", mirror_url: "" }, 400);
  assert.match(badDownload.error, /自定义镜像地址/);
  assert.match(badDownload.error, /直连回退已关闭/);
  assert.match(badDownload.error, /本次设置未保存。直连回退仅在当前运行中临时关闭/);
  const after = await network();
  assert.equal(after.settings.direct_fallback, true);
  assert.equal(after.effective.directFallback, false);

  // 地址过长（另一个提前返回的 400）也一样。
  const tooLong = await network({ revision: after.revision, direct_fallback: false, url: "http://127.0.0.1/" + "a".repeat(520) }, 400);
  assert.match(tooLong.error, /过长/);
  assert.match(tooLong.error, /直连回退已关闭/);
  assert.match(tooLong.error, /本次设置未保存/);
  assert.equal((await network()).settings.direct_fallback, true);
});
