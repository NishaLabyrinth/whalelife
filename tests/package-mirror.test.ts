/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { open, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { configureDownloadSources } from "../core/download-sources.ts";
import { configureNetworkProxy } from "../core/network-proxy.ts";
import { ensureOfficialPackage } from "../core/official-package-download.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const repository = "https://github.com/example/plugin";
const assetUrl = repository + "/releases/download/v1/plugin.wlpkg.gz";
const mirror = "https://mirror.example.com";
const mirrored = mirror + new URL(assetUrl).pathname;
const bytes = Buffer.from("verified bytes");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const asset = { repository, assetUrl, sizeBytes: bytes.length, sha256 };
const cache = (root: string) => join(root, ".artifacts", "official-packages");
const name = sha256 + ".wlpkg.gz";

function configure(t: TestContext, mode = "custom") {
  configureDownloadSources({ download_mode: mode, mirror_url: mode === "custom" ? mirror : "" });
  t.after(() => configureDownloadSources({ download_mode: "github" }));
}

test("each new default download starts with GH-Proxy and only falls back as far as necessary", async t => {
  configure(t, "multi");
  const sources = ["https://gh-proxy.org/" + assetUrl, "https://ghfast.top/" + assetUrl, assetUrl];
  const calls: string[] = [];
  let winner = "";
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    calls.push(url.href);
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "manual");
    assert.equal(url.search, "");
    if (url.href === winner) return new Response(bytes);
    if (url.href === sources[0]) return new Response(Buffer.alloc(bytes.length));
    if (url.href === sources[1]) return Response.redirect("https://other.example/download");
    return new Response(null, { status: 502 });
  });
  for (const index of [1, 2, 0, -1]) {
    winner = sources[index] ?? "";
    const root = await temporaryDirectory("whale-three-sources-");
    if (index < 0) {
      await assert.rejects(ensureOfficialPackage(root, asset), /502/);
      assert.deepEqual(calls.splice(0), sources);
      assert.deepEqual(await readdir(cache(root)), []);
      continue;
    }
    await ensureOfficialPackage(root, asset);
    await ensureOfficialPackage(root, asset);
    assert.deepEqual(calls.splice(0), sources.slice(0, index + 1));
    assert.deepEqual(await readFile(join(cache(root), name)), bytes);
    assert.deepEqual(await readdir(cache(root)), [name]);
  }
});

test("both mirrors get six seconds to start, and cancelling the second stops fallback", async t => {
  configure(t, "multi");
  const calls: string[] = [];
  const sources = ["gh-proxy.org", "ghfast.top", "github.com"];
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let cancel = false;
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    calls.push(url.host);
    if (cancel && url.hostname === sources[1]) throw new DOMException("cancelled", "AbortError");
    t.mock.timers.tick(5999);
    assert.equal(init.signal!.aborted, false);
    t.mock.timers.tick(1);
    init.signal!.throwIfAborted();
    return new Response(bytes);
  });
  await ensureOfficialPackage(await temporaryDirectory("whale-three-sources-"), asset);
  assert.deepEqual(calls.splice(0), sources);
  cancel = true;
  const root = await temporaryDirectory("whale-three-sources-");
  await assert.rejects(ensureOfficialPackage(root, asset), /cancelled/);
  assert.deepEqual(calls, sources.slice(0, 2));
  assert.deepEqual(await readdir(cache(root)), []);
});

test("a failed source gets one fresh verified attempt, shared by concurrent installations", async t => {
  configure(t);
  const calls: string[] = [];
  const errors = [
    new Response(null, { status: 404 }),
    new Response(null, { status: 302, headers: { location: "https://objects.githubusercontent.com/untrusted" } }),
    new Response(bytes, { headers: { "content-length": "10000" } }),
    new Response(Buffer.concat([bytes, bytes])),
    new Response(bytes.subarray(0, 2)),
    new Response(Buffer.alloc(bytes.length)),
    new Response(new ReadableStream({
      start(controller) { controller.enqueue(bytes.subarray(0, 2)); },
      pull(controller) { controller.error(Error("reset during download")); },
    })),
  ];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    calls.push(url.href);
    return url.href === mirrored ? errors.shift()! : new Response(bytes);
  });
  while (errors.length) {
    const root = await temporaryDirectory("whale-package-mirror-");
    await Promise.all([ensureOfficialPackage(root, asset), ensureOfficialPackage(root, asset)]);
    await ensureOfficialPackage(root, asset);
    assert.deepEqual(calls.splice(0), [mirrored, assetUrl]);
    assert.deepEqual(await readdir(cache(root)), [name]);
    assert.deepEqual(await readFile(join(cache(root), name)), bytes);
  }
});

test("automatic fallback uses the public release URL, never a signed CDN redirect or credentials", async t => {
  configure(t, "auto");
  const root = await temporaryDirectory("whale-package-mirror-");
  const cdn = "https://release-assets.githubusercontent.com/x?signature=private";
  const calls: { url: URL; init: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    calls.push({ url, init });
    if (url.href === assetUrl) return new Response(null, { status: 302, headers: { location: cdn } });
    if (url.href === cdn) throw TypeError("network error");
    return new Response(bytes);
  });
  await assert.rejects(ensureOfficialPackage(root, { ...asset, assetUrl: assetUrl + "?token=secret" }), /发行包地址/);
  await ensureOfficialPackage(root, asset);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url.href, assetUrl);
  assert.equal(calls[1].url.href, cdn);
  const { url, init } = calls[2];
  assert.notEqual(url.origin, new URL(assetUrl).origin);
  assert.ok(url.href.endsWith(assetUrl));
  assert.equal(url.search, "");
  assert.equal(init.credentials, "omit");
  assert.equal(init.redirect, "manual");
  assert.equal(init.referrerPolicy, "no-referrer");
  assert.deepEqual(init.headers, { Accept: "application/octet-stream", "Accept-Encoding": "identity" });
  assert.deepEqual(await readFile(join(cache(root), name)), bytes);
});

test("a stalled first source yields promptly to the backup", async t => {
  configure(t);
  const root = await temporaryDirectory("whale-package-mirror-");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    calls.push(url.href);
    t.mock.timers.tick(10_000);
    init.signal!.throwIfAborted();
    return new Response(bytes);
  });
  await ensureOfficialPackage(root, asset);
  assert.deepEqual(calls, [mirrored, assetUrl]);
  assert.deepEqual(await readdir(cache(root)), [name]);
});

test("mirror-first streams through the configured proxy and keeps the normal timeout after the first byte", async t => {
  configure(t, "mirror");
  configureNetworkProxy({ enabled: true, url: "http://127.0.0.1:3128" }, {});
  t.after(() => { configureNetworkProxy(undefined, {}); });
  const root = await temporaryDirectory("whale-package-mirror-");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls: { url: URL; init: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(bytes.subarray(0, 2)); },
      pull(controller) {
        t.mock.timers.tick(10_000);
        init.signal!.throwIfAborted();
        controller.enqueue(bytes.subarray(2));
        controller.close();
      },
    }, { highWaterMark: 0 }));
  });
  await ensureOfficialPackage(root, asset);
  assert.equal(calls.length, 1);
  assert.notEqual(calls[0].url.origin, new URL(assetUrl).origin);
  assert.ok("dispatcher" in calls[0].init);
  assert.deepEqual(await readFile(join(cache(root), name)), bytes);
});

test("no retries after all sources fail verification, and no partial cache", async t => {
  configure(t);
  const root = await temporaryDirectory("whale-package-mirror-");
  const download = t.mock.method(globalThis, "fetch", async () => new Response(Buffer.alloc(bytes.length)));
  await assert.rejects(ensureOfficialPackage(root, asset), /SHA-256/);
  assert.equal(download.mock.callCount(), 2);
  assert.deepEqual(await readdir(cache(root)), []);
});

test("shutdown and local write errors never trigger a second transfer", async t => {
  configure(t);
  const root = await temporaryDirectory("whale-package-mirror-");
  const shutdown = new AbortController();
  const download = t.mock.method(globalThis, "fetch", async () => {
    if (!shutdown.signal.aborted) shutdown.abort(Error("cancelled"));
    return new Response(bytes);
  });
  await assert.rejects(ensureOfficialPackage(root, asset, shutdown.signal), /cancelled/);
  assert.equal(download.mock.callCount(), 1);
  assert.deepEqual(await readdir(cache(root)), []);
  const file = await open(join(root, "fixture"), "wx");
  await file.close();
  t.mock.method(Object.getPrototypeOf(file), "writeFile", async () => { throw Error("disk full"); });
  await assert.rejects(ensureOfficialPackage(root, asset), /disk full/);
  assert.equal(download.mock.callCount(), 2);
  assert.deepEqual(await readdir(cache(root)), []);
});
