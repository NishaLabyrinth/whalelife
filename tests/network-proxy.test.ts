/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { boot } from "../core/index.ts";
import { latestHostRelease } from "../core/host-release.ts";
import { withModelResponse } from "../core/model-http.ts";
import { bypassProxy, configureNetworkProxy, dispatcherFor, networkFetch, networkProxyNeedsApply, normalizeProxyURL, parseNoProxy, redactProxyURL, setRunningDirectFallback, summary, testProxyConnection, validateNetworkProxy } from "../core/network-proxy.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

test("proxy addresses normalise to http proxies and reject unsupported forms", () => {
  assert.equal(normalizeProxyURL("192.168.2.12:7890"), "http://192.168.2.12:7890");
  assert.equal(normalizeProxyURL("  http://127.0.0.1:7890/ "), "http://127.0.0.1:7890");
  // 与模型连接的代理限制一致：带认证信息的地址一律拒绝，避免凭据被保存或回显。
  assert.equal(normalizeProxyURL("http://user:pw@10.0.0.1:8080"), "");
  assert.equal(normalizeProxyURL("http://user@10.0.0.1:8080"), "");
  assert.equal(normalizeProxyURL("socks5://127.0.0.1:7890"), "");
  assert.equal(normalizeProxyURL("https://127.0.0.1:7890"), "");
  assert.equal(normalizeProxyURL("http://127.0.0.1:7890/path"), "");
  assert.equal(normalizeProxyURL("http://127.0.0.1:7890?x=1"), "");
  assert.equal(normalizeProxyURL(""), "");
  assert.equal(normalizeProxyURL(undefined), "");
  assert.equal(normalizeProxyURL("http://" + "a".repeat(600)), "");
});

test("NO_PROXY rules match hosts, domain suffixes and optional ports", () => {
  assert.deepEqual(parseNoProxy(" 127.0.0.1, .Example.com ,, "), ["127.0.0.1", ".example.com"]);
  const rules = parseNoProxy("127.0.0.1,.example.com,intranet:8080");
  assert.equal(bypassProxy("127.0.0.1", "9270", rules), true);
  assert.equal(bypassProxy("localhost", "9270", rules), true);
  assert.equal(bypassProxy("api.example.com", "443", rules), true);
  assert.equal(bypassProxy("example.com", "443", rules), true);
  assert.equal(bypassProxy("notexample.com", "443", rules), false);
  assert.equal(bypassProxy("intranet", "8080", rules), true);
  assert.equal(bypassProxy("intranet", "9090", rules), false);
  assert.equal(bypassProxy("github.com", "443", parseNoProxy("*")), true);
  // 回环地址始终直连，即使规则为空。
  assert.equal(bypassProxy("127.0.0.1", "80", []), true);
  assert.equal(bypassProxy("::1", "80", []), true);
});

test("the proxy stays off by default and ignores environment proxies until explicitly enabled", () => {
  try {
    // 默认关闭：即使进程带 HTTPS_PROXY 也不启用，保持改动前的出网行为。
    const off = configureNetworkProxy({ enabled: false, url: "http://ignored:1" }, { HTTPS_PROXY: "http://10.0.0.1:8080", NO_PROXY: "localhost" });
    assert.equal(off.enabled, false);
    assert.equal(summary().enabled, false);
    assert.equal(dispatcherFor("https://github.com"), undefined);
    assert.equal(configureNetworkProxy(undefined, { HTTPS_PROXY: "http://10.0.0.1:8080" }).enabled, false);
    // 显式打开开关、地址留空时，才使用环境变量里的代理。
    const fromEnv = configureNetworkProxy({ enabled: true, url: "" }, { HTTPS_PROXY: "http://10.0.0.1:8080", NO_PROXY: "localhost" });
    assert.equal(fromEnv.enabled, true);
    assert.equal(fromEnv.source, "env");
    assert.equal(fromEnv.url, "http://10.0.0.1:8080");
    assert.deepEqual(fromEnv.noProxy, ["localhost"]);
    // 打开开关却没有可用地址时直接报错，不会静默直连。
    assert.throws(() => configureNetworkProxy({ enabled: true, url: "" }, {}), /请填写有效的 HTTP 代理地址/);
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("interface settings win over the environment and honour their own NO_PROXY", () => {
  try {
    const active = configureNetworkProxy(
      { enabled: true, url: "10.1.1.1:3128", no_proxy: "127.0.0.1,corp.example.com" },
      { HTTPS_PROXY: "http://10.0.0.1:8080", NO_PROXY: "localhost" },
    );
    assert.equal(active.enabled, true);
    assert.equal(active.source, "settings");
    assert.equal(active.url, "http://10.1.1.1:3128");
    assert.deepEqual(active.noProxy, ["127.0.0.1", "corp.example.com"]);
    assert.notEqual(dispatcherFor("https://github.com"), undefined);
    assert.equal(dispatcherFor("https://api.corp.example.com"), undefined);
    assert.equal(dispatcherFor("http://127.0.0.1:9270"), undefined);
    // 关闭后立即回到直连。
    assert.equal(configureNetworkProxy({ enabled: false }, {}).enabled, false);
    assert.equal(dispatcherFor("https://github.com"), undefined);
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("a refused connection is reported instead of thrown", async () => {
  try {
    const result = await testProxyConnection("http://127.0.0.1:9", 3_000);
    assert.equal(result.ok, false);
    assert.equal(result.mode, "direct");
    assert.ok(result.ms >= 0);
    assert.ok(result.error);
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("networkFetch stays a plain request when no proxy is configured", async () => {
  try {
    await assert.rejects(networkFetch("http://127.0.0.1:9/"));
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("credentialed proxy addresses are rejected everywhere and never leak", async () => {
  try {
    assert.equal(redactProxyURL("http://127.0.0.1:7890"), "http://127.0.0.1:7890");
    assert.equal(redactProxyURL("http://fake-user:fake-pass@10.0.0.1:8080"), "http://***@10.0.0.1:8080");
    assert.throws(() => configureNetworkProxy({ enabled: true, url: "http://fake-user:fake-pass@10.0.0.1:8080" }, {}),
      (error: any) => !/fake-user|fake-pass/.test(String(error?.message)));
    assert.throws(() => validateNetworkProxy({ enabled: true, url: "http://fake-user:fake-pass@10.0.0.1:8080" }, {}),
      (error: any) => !/fake-user|fake-pass/.test(String(error?.message)));
    // 环境变量里的凭据同样不会被采用。
    assert.throws(() => configureNetworkProxy({ enabled: true, url: "" },
      { HTTPS_PROXY: "http://fake-user:fake-pass@10.0.0.1:8080" }), /请填写有效的 HTTP 代理地址/);
    assert.doesNotMatch(JSON.stringify(summary()), /fake-user|fake-pass/);
    const tested = await testProxyConnection("https://github.com", 50);
    assert.doesNotMatch(JSON.stringify(tested), /fake-user|fake-pass/);
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("an invalid proxy address leaves the previous connection intact", () => {
  try {
    const active = configureNetworkProxy({ enabled: true, url: "http://10.0.0.1:8080" }, {});
    assert.equal(active.enabled, true);
    assert.throws(() => configureNetworkProxy({ enabled: true, url: "socks5://10.0.0.1:8080" }, {}), /仅支持 HTTP 主机/);
    // 旧设置与旧分发器仍在，原连接还能继续用。
    assert.deepEqual(summary(), active);
    assert.notEqual(dispatcherFor("https://github.com"), undefined);
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("validateNetworkProxy 只试建，不切换当前代理", () => {
  try {
    configureNetworkProxy({ enabled: true, url: "http://10.0.0.1:8080" }, {});
    assert.throws(() => validateNetworkProxy({ enabled: true, url: "socks5://10.0.0.1:8080" }, {}));
    assert.equal(summary().url, "http://10.0.0.1:8080");
    validateNetworkProxy({ enabled: true, url: "http://10.0.0.2:8080" }, {});
    assert.equal(summary().url, "http://10.0.0.1:8080");
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("the connection test reports the route actually used for the target", async (t) => {
  const seen: any[] = [];
  t.mock.method(globalThis, "fetch", async (_input: any, init: any) => {
    seen.push({ dispatcher: init?.dispatcher });
    return new Response(null, { status: 204 });
  });
  try {
    // 命中 NO_PROXY：实际直连，结果必须标注直连且不带代理地址。
    configureNetworkProxy({ enabled: true, url: "http://127.0.0.1:9", no_proxy: "github.com" }, {});
    const bypassed = await testProxyConnection("https://github.com", 100);
    assert.equal(bypassed.ok, true);
    assert.equal(bypassed.mode, "direct");
    assert.equal(bypassed.proxy, "");
    assert.equal(seen.at(-1).dispatcher, undefined);
    // 不在 NO_PROXY 里：经代理。
    configureNetworkProxy({ enabled: true, url: "http://127.0.0.1:9", no_proxy: "" }, {});
    const proxied = await testProxyConnection("https://github.com", 100);
    assert.equal(proxied.mode, "proxy");
    assert.equal(proxied.proxy, "http://127.0.0.1:9");
    assert.notEqual(seen.at(-1).dispatcher, undefined);
    // 按尚未保存的候选设置测试：候选关闭时直连，候选开启且命中 NO_PROXY 时直连。
    const candidateOff = await testProxyConnection("https://github.com", 100, { enabled: false, url: "", no_proxy: "" });
    assert.equal(candidateOff.mode, "direct");
    const candidateBypass = await testProxyConnection("https://github.com", 100,
      { enabled: true, url: "http://10.0.0.9:8080", no_proxy: "github.com" });
    assert.equal(candidateBypass.mode, "direct");
    assert.equal(candidateBypass.proxy, "");
    // 候选地址非法时直接返回错误，不发起请求。
    const before = seen.length;
    const invalid = await testProxyConnection("https://github.com", 100, { enabled: true, url: "socks5://10.0.0.9:8080" });
    assert.equal(invalid.ok, false);
    assert.match(String(invalid.error), /仅支持 HTTP 主机/);
    assert.equal(seen.length, before);
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("开关关闭时环境变量代理不影响模型请求，开启后才生效且模型自己的代理优先", async (t) => {
  const seen: any[] = [];
  t.mock.method(globalThis, "fetch", async (_input: any, init: any) => {
    seen.push({ dispatcher: init?.dispatcher });
    return new Response("ok", { status: 200 });
  });
  const provider: any = { base_url: "https://models.example/v1", api_key: "synthetic", timeout_seconds: 30, proxy_url: "" };
  try {
    configureNetworkProxy({ enabled: false }, { HTTPS_PROXY: "http://10.0.0.1:8080" });
    await withModelResponse(provider, "/models", undefined, (response: Response) => response.text());
    assert.equal(seen.at(-1).dispatcher, undefined);
    configureNetworkProxy({ enabled: true, url: "http://10.0.0.2:8080" }, {});
    const globalAgent = dispatcherFor("https://models.example/v1");
    await withModelResponse(provider, "/models", undefined, (response: Response) => response.text());
    assert.equal(seen.at(-1).dispatcher, globalAgent);
    // 连接自己配置了代理时，使用它自己的代理而不是全局代理。
    await withModelResponse({ ...provider, proxy_url: "http://10.0.0.3:8080" }, "/models", undefined,
      (response: Response) => response.text());
    assert.notEqual(seen.at(-1).dispatcher, undefined);
    assert.notEqual(seen.at(-1).dispatcher, globalAgent);
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("启动时遇到无法创建的代理配置仍能启动并按直连运行", async (t) => {
  const root = await temporaryDirectory("whale-network-boot-");
  await mkdir(join(root, "config"), { recursive: true });
  await writeFile(join(root, "config/config.json"), JSON.stringify({
    web: { host: "127.0.0.1", port: 0, password: "test" }, log: { level: "error" },
    providers: [{ id: "relay", name: "Relay", protocol: "openai-compatible", enabled: true,
      base_url: "http://127.0.0.1:9/v1", api_key: "", timeout_seconds: 5 }],
    models: [{ id: "chat-one", model: "example-chat", provider: "relay", type: "chat", name: "One",
      enabled: true, parameters: {}, context_window: 32000 }],
    model_bindings: { chat: "chat-one" }, memory: { root: "memory" },
    personas: { fish: { name: "Test persona", file: "memory/personas/fish.md", model: "chat-one", permission: "off" } },
    channels: { web: { persona: "fish", permission: "off" } },
    network: { enabled: true, url: "socks5://127.0.0.1:9" },
  }));
  const app = await boot(root);
  try {
    assert.equal(summary().enabled, false);
    assert.equal(dispatcherFor("https://github.com"), undefined);
  } finally {
    await app.close();
    configureNetworkProxy(undefined, {});
  }
});

test("代理连接失败时，只有打开直连回退且标明公开下载的请求才回退一次", async (t) => {
  const seen: any[] = [];
  let proxyFails = true;
  let directFails = false;
  const refused = () => new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
  t.mock.method(globalThis, "fetch", async (_input: any, init: any) => {
    seen.push(init?.dispatcher);
    if (init?.signal?.aborted) throw new DOMException("This operation was aborted", "AbortError");
    if (init?.dispatcher) {
      if (proxyFails) throw refused();
      return new Response("proxy", { status: 200 });
    }
    if (directFails) throw refused();
    return new Response("direct", { status: 200 });
  });
  try {
    // 旧配置（没写 direct_fallback）：即使调用方标明公开下载，也不回退。
    configureNetworkProxy({ enabled: true, url: "http://127.0.0.1:9" }, {});
    await assert.rejects(networkFetch("https://gh-proxy.org/example", {}, "public-download"), TypeError);
    assert.equal(seen.length, 1);
    // 明确关闭同样不回退。
    seen.length = 0;
    configureNetworkProxy({ enabled: true, url: "http://127.0.0.1:9", direct_fallback: false }, {});
    await assert.rejects(networkFetch("https://gh-proxy.org/example", {}, "public-download"), TypeError);
    assert.equal(seen.length, 1);
    // 打开回退后：公开下载的无体 GET 走代理失败 → 直连一次。
    seen.length = 0;
    configureNetworkProxy({ enabled: true, url: "http://127.0.0.1:9", direct_fallback: true }, {});
    const viaDirect = await networkFetch("https://gh-proxy.org/example", {}, "public-download");
    assert.equal(await viaDirect.text(), "direct");
    assert.equal(seen.length, 2);
    assert.notEqual(seen[0], undefined);
    assert.equal(seen[1], undefined);
    // 没有标明公开下载的普通请求（例如模型列表）不回退。
    seen.length = 0;
    await assert.rejects(networkFetch("https://gh-proxy.org/example"), TypeError);
    assert.equal(seen.length, 1);
    // 直连也失败：只试两次，不再多试，错误照原样抛出。
    seen.length = 0;
    directFails = true;
    await assert.rejects(networkFetch("https://gh-proxy.org/example", {}, "public-download"), TypeError);
    assert.equal(seen.length, 2);
    // 调用方已取消：不再直连重试。
    seen.length = 0;
    directFails = false;
    await assert.rejects(networkFetch("https://gh-proxy.org/example", { signal: AbortSignal.abort() }, "public-download"));
    assert.equal(seen.length, 1);
    // 代理正常：不发第二次请求。
    seen.length = 0;
    proxyFails = false;
    const viaProxy = await networkFetch("https://gh-proxy.org/example", {}, "public-download");
    assert.equal(await viaProxy.text(), "proxy");
    assert.equal(seen.length, 1);
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("回退只认公开下载的无体 GET/HEAD 与明确的连接错误码", async (t) => {
  const later = Date.now() + 61_000;
  t.mock.method(Date, "now", () => later);
  const calls: any[] = [], warnings: string[] = [];
  const refused = new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
  let failure: Error | Response = refused;
  let abort: AbortController | undefined;
  t.mock.method(console, "warn", (line: string) => warnings.push(line));
  t.mock.method(globalThis, "fetch", async (_url: any, init: any) => {
    calls.push(init.dispatcher);
    if (failure instanceof Response) return failure;
    abort?.abort(failure);
    throw failure;
  });
  const url = "https://target.example/path?key=private";
  const single = async (init: RequestInit, purpose?: string, target = url) => {
    calls.length = 0;
    await assert.rejects(networkFetch(target, init, purpose as any), (e) => e === failure);
    assert.equal(calls.length, 1);
  };
  try {
    // 未打开开关：即使公开下载也不回退（旧行为）。
    await single({}, "public-download");
    configureNetworkProxy({ enabled: true, url: "127.0.0.1:9", no_proxy: ".skip.example", direct_fallback: true }, {});
    // 命中 NO_PROXY：本来就不走代理，不回退。
    await single({}, "public-download", "https://sub.skip.example");
    assert.equal(calls[0], undefined);
    // 带请求体 / 非 GET HEAD：只发一次。
    await single({ method: "POST", body: "model input" }, "public-download");
    await single({ method: "POST", body: new ReadableStream() }, "public-download");
    await single({ method: "DELETE" }, "public-download");
    await single({ body: "invalid GET" }, "public-download");
    // 即使误标为公开下载，用户凭据也不能随直连重发。
    for (const headers of [{ Authorization: "Bearer fake" }, new Headers({ cookie: "fake=1" }),
      [["Proxy-Authorization", "fake"]], { "X-API-Key": "fake" }] as HeadersInit[])
      await single({ headers }, "public-download");
    await single({ credentials: "include" }, "public-download");
    await single({}, "public-download", "https://user:fake@target.example/file");
    // 已取消的请求不回退。
    abort = new AbortController();
    await single({ signal: abort.signal }, "public-download");
    abort = undefined;
    // 原因不明或不是连接类错误码：保留原错误，不回退。
    for (const error of [new TypeError("Invalid header"), new TypeError("fetch failed"),
      new TypeError("fetch failed", { cause: Error("unexpected redirect") }),
      new TypeError("fetch failed", { cause: { code: "CERT_HAS_EXPIRED" } })]) {
      failure = error;
      await single({}, "public-download");
    }
    // HTTP 状态错误不是连接失败。
    failure = new Response("error", { status: 503 });
    calls.length = 0;
    assert.equal(await networkFetch(url, {}, "public-download"), failure);
    assert.equal(calls.length, 1);
    assert.equal(warnings.length, 0);
    // 公开下载的 HEAD：代理拒连 → 直连一次；一分钟内只提示一次，且不带查询串。
    failure = refused;
    calls.length = 0;
    for (let i = 0; i < 2; i++) await assert.rejects(networkFetch(url, { method: "HEAD" }, "public-download"), refused);
    assert.deepEqual(calls.map(Boolean), [true, false, true, false]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /ECONNREFUSED.*target.example/);
    assert.doesNotMatch(warnings[0], /private/);
    failure = new TypeError("fetch failed", { cause: new AggregateError([{ code: "ENETUNREACH" }, { code: "ECONNREFUSED" }]) });
    calls.length = 0;
    await assert.rejects(networkFetch(url, {}, "public-download"), failure);
    assert.deepEqual(calls.map(Boolean), [true, false]);
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("代理切换期间失败的旧请求不能借用新设置直连", async t => {
  t.after(() => { configureNetworkProxy(undefined, {}); });
  const error = new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
  const calls: boolean[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: any) => {
    calls.push(Boolean(init.dispatcher));
    throw error;
  });
  const settings = { enabled: true, url: "127.0.0.1:9" };
  for (const direct_fallback of [false, true]) {
    configureNetworkProxy({ ...settings, direct_fallback }, {});
    const request = networkFetch("https://target.invalid/file", {}, "public-download");
    configureNetworkProxy({ ...settings, direct_fallback: !direct_fallback }, {});
    await assert.rejects(request, e => e === error);
  }
  assert.deepEqual(calls, [true, true]);
});

test("切换代理不截断已返回的流，读完后旧隧道释放", { timeout: 5000 }, async (t) => {
  const proxy = createServer();
  t.after(() => { configureNetworkProxy(undefined, {}); proxy.close(); });
  const connected = once(proxy, "connect");
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  configureNetworkProxy({ enabled: true, url: "127.0.0.1:" + (proxy.address() as any).port }, {});
  const request = networkFetch("http://target.invalid/file");
  const [, socket] = await connected;
  t.after(() => socket.destroy());
  const closed = once(socket, "close");
  socket.on("end", () => socket.end());
  socket.resume();
  socket.write("HTTP/1.1 200 OK\r\n\r\n");
  await once(socket, "data");
  socket.write("HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nabc");
  const response = await request;
  configureNetworkProxy(undefined, {});
  await new Promise(resolve => setTimeout(resolve, 50));
  socket.write("def");
  assert.equal(await response.text(), "abcdef");
  await closed;
});

test("真实代理拒连时只有公开下载 GET 回退，连接测试报告原路线", async t => {
  const original = globalThis.fetch;
  const calls: boolean[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: any) => {
    calls.push(Boolean(init.dispatcher));
    return init.dispatcher ? original(url, init) : new Response("direct");
  });
  const candidate = { enabled: true, url: "127.0.0.1:9", direct_fallback: true };
  const url = "https://target.invalid/file";
  t.after(() => { configureNetworkProxy(undefined, {}); });
  configureNetworkProxy(candidate, {});
  assert.equal(await (await networkFetch(url, {}, "public-download")).text(), "direct");
  await assert.rejects(networkFetch(url), (error: any) => error.cause?.code === "ECONNREFUSED");
  await assert.rejects(networkFetch(url, { method: "POST", body: "data" }, "public-download"),
    (error: any) => error.cause?.code === "ECONNREFUSED");
  const result = await testProxyConnection(url, 3000, candidate);
  assert.equal(result.ok, false);
  assert.equal(result.mode, "proxy");
  assert.equal((await testProxyConnection("bad target", 3000, candidate)).ok, false);
  assert.deepEqual(calls, [true, false, true, true, true]);
});


test("本体更新检查的清单请求标为公开下载：代理拒连时回退直连", async t => {
  const repo = "https://github.com/iinukami/whalelife";
  const version = "0.10.0";
  const tagged = repo + "/releases/download/v" + version + "/whalelife-update.json";
  const latest = repo + "/releases/latest/download/whalelife-update.json";
  const manifest = { format: 1, version, size: 100, sha256: "a".repeat(64) };
  let dispatched = 0, direct = 0;
  t.after(() => { configureNetworkProxy(undefined, {}); });
  t.mock.method(globalThis, "fetch", async (input: any, init: any) => {
    if (init?.dispatcher) { dispatched++; throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }); }
    direct++;
    const address = String(input);
    if (address === latest) return Response.redirect(tagged);
    if (address === tagged) return Response.json(manifest);
    throw Error("unexpected request: " + address);
  });
  configureNetworkProxy({ enabled: true, url: "127.0.0.1:9", direct_fallback: true }, {});
  const found = await latestHostRelease("0.9.30");
  assert.equal(found?.version, version);
  assert.equal(dispatched, 2);
  assert.equal(direct, 2);
  // 开关关闭时仍只试代理（旧行为）。
  configureNetworkProxy({ enabled: true, url: "127.0.0.1:9" }, {});
  dispatched = direct = 0;
  await assert.rejects(latestHostRelease("0.9.30"), (error: any) => error.message === "fetch failed");
  assert.equal(dispatched, 2);
  assert.equal(direct, 0);
});

test("设置解析不出来时，运行中还有代理在生效就当作需要处理；没有运行中的代理才放过", t => {
  t.after(() => { configureNetworkProxy(undefined, {}); });
  configureNetworkProxy({ enabled: true, url: "http://127.0.0.1:9", direct_fallback: true }, {});
  // 开着代理却清空地址、又没有环境变量：整份设置没法应用（plan 会抛）。运行中还有一份代理在生效，
  // 这份坏设置就不能被当成「无需处理」——否则保存会回 200「已保存」而运行值原样不动。
  assert.equal(networkProxyNeedsApply({ enabled: true, url: "", direct_fallback: false }, {}), true);
  assert.equal(networkProxyNeedsApply({ enabled: true, url: "", direct_fallback: true }, {}), true);
  // 把运行中的回退单独关掉，运行中的代理仍在：照样算需要处理。
  assert.equal(setRunningDirectFallback(false), true);
  assert.equal(summary().directFallback, false);
  assert.equal(setRunningDirectFallback(false), false);
  assert.equal(networkProxyNeedsApply({ enabled: true, url: "", direct_fallback: false }, {}), true);
  // 运行中已经没有代理时不算「需要处理」（历史遗留的无效地址只改下载源照旧能保存）。
  configureNetworkProxy(undefined, {});
  assert.equal(networkProxyNeedsApply({ enabled: true, url: "", direct_fallback: false }, {}), false);
});
