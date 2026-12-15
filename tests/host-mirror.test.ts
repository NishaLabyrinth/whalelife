/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { configureDownloadSources, downloadCandidates } from "../core/download-sources.ts";
import { hostAssetName, hostManifestName, hostReleaseRootFiles, latestHostRelease, stageHostRelease } from "../core/host-release.ts";
import { HostUpdates } from "../core/host-updates.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const repo = "https://github.com/iinukami/whalelife";
const version = "0.10.0";
const base = repo + "/releases/download/v" + version + "/";
const assetURL = base + hostAssetName(version);
const mirror = "https://mirror.example.com";
const mirrorURL = mirror + new URL(assetURL).pathname;
const latest = repo + "/releases/latest/download/" + hostManifestName;
const tagged = base + hostManifestName;
const pkg = { name: "whalelife", version };
const contents = {
  ...Object.fromEntries(hostReleaseRootFiles.map(path => [path, "fixture"])),
  "package.json": JSON.stringify(pkg),
  "package-lock.json": JSON.stringify({ ...pkg, lockfileVersion: 3, packages: { "": pkg } }),
  "core/index.ts": "export {};",
  "market/catalog.json": "{}",
  "market/official-releases.json": "[]",
};
const files = Object.entries(contents).map(([path, value]) => ({ path, size: Buffer.byteLength(value) }));
const archive = gzipSync(JSON.stringify({ format: 1, version, files }) + "\n" + Object.values(contents).join(""));
const release = { version, url: repo + "/releases/tag/v" + version,
  size: archive.length, digest: createHash("sha256").update(archive).digest("hex") };
const manifest = JSON.stringify({ format: 1, version, sha256: release.digest, size: release.size });
const api = "https://api.github.com/repos/iinukami/whalelife/releases/latest";
const mirrorManifest = mirror + new URL(tagged).pathname;
const pin = { name: hostManifestName, state: "uploaded", browser_download_url: tagged, size: Buffer.byteLength(manifest),
  digest: "sha256:" + createHash("sha256").update(manifest).digest("hex") };
const metadata = { tag_name: "v" + version, html_url: release.url, draft: false, prerelease: false, assets: [pin] };
const valid = () => new Response(new Uint8Array(archive));
const stage = () => temporaryDirectory("whale-host-mirror-");

function configure(t: TestContext, mode = "custom") {
  configureDownloadSources({ download_mode: mode, mirror_url: mode === "custom" ? mirror : "" });
  t.after(() => configureDownloadSources({ download_mode: "github" }));
}

function automaticURLs(source: string) {
  const urls = downloadCandidates(new URL(source));
  assert.equal(urls.length, 3);
  assert.equal(new Set(urls.map(url => url.origin)).size, 3);
  assert.equal(urls[0].href, "https://gh-proxy.org/" + source);
  assert.equal(urls[2].href, source);
  return urls.map(url => url.href);
}

test("healthy GitHub checks never query the API or mirror, even with a preferred mirror for archives", async t => {
  configure(t);
  const root = await stage();
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL, init: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url === latest) return Response.redirect(tagged);
    if (url === tagged) return Response.json({ format: 1, version, sha256: release.digest, size: release.size });
    assert.equal(url, mirrorURL);
    assert.equal(init.redirect, "manual");
    assert.equal(init.credentials, "omit");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.deepEqual(init.headers, { Accept: "application/octet-stream", "Accept-Encoding": "identity" });
    return valid();
  });
  const approved = await latestHostRelease("0.9.1");
  assert.deepEqual(approved, release);
  assert.deepEqual(calls, [latest, tagged]);
  await stageHostRelease(approved, root);
  assert.deepEqual(calls, [latest, tagged, mirrorURL]);
  assert.equal(await readFile(join(root, "core/index.ts"), "utf8"), contents["core/index.ts"]);
});

test("HTTP failures, untrusted redirects and invalid direct manifests never trigger a fallback", async t => {
  configure(t, "auto");
  for (const response of [403, 404, 429, 503].map(status => new Response(null, { status })).concat(Response.redirect(mirrorManifest))) {
    const calls: string[] = [];
    await assert.rejects(latestHostRelease("0.9.1", async url => {
      calls.push(String(url));
      return response;
    }), /403|缺少更新清单|限制|503|正式版本标签/);
    assert.deepEqual(calls, [latest]);
  }
  for (const response of [new Response(null, { status: 403 }), Response.redirect(mirrorManifest),
    new Response(null, { status: 302, headers: { location: "https://[" } }), new Response("bad"),
    new Response("x".repeat(16 * 1024 + 1)), Response.json({ format: 2 })]) {
    const calls: string[] = [];
    await assert.rejects(latestHostRelease("0.9.1", async url => {
      calls.push(String(url));
      return String(url) === latest ? Response.redirect(tagged) : response;
    }));
    assert.deepEqual(calls, [latest, tagged]);
  }
});

test("transport fallback checks the official latest release then verifies its tagged mirror copy within the UI deadline", async t => {
  configure(t);
  const calls: string[] = [], waits: number[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => { waits.push(ms); return new AbortController().signal; });
  let backup: AbortSignal | null | undefined;
  const result = await latestHostRelease("0.9.1", async (input, init) => {
    const url = String(input);
    calls.push(url);
    if (url === latest) throw new DOMException("timeout", "TimeoutError");
    assert.equal(init?.credentials, "omit");
    assert.equal(init?.redirect, "manual");
    assert.equal(init?.referrerPolicy, "no-referrer");
    assert.equal(new Headers(init?.headers).has("Authorization"), false);
    backup ??= init?.signal;
    assert.ok(backup);
    assert.equal(init?.signal, backup);
    if (url === api) return Response.json(metadata);
    return new Response(manifest);
  });
  assert.deepEqual(result, release);
  assert.deepEqual(calls, [latest, api, mirrorManifest]);
  assert.deepEqual(waits, [10_000, 8_000]);
});

test("automatic manifest retry reserves time for the second mirror after the GitHub API pins the tag", async t => {
  configure(t, "multi");
  const [first, second] = automaticURLs(tagged);
  const calls: string[] = [], waits: number[] = [];
  const timers: AbortController[] = [];
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    waits.push(ms);
    const controller = new AbortController();
    timers.push(controller);
    return controller.signal;
  });
  const result = await latestHostRelease("0.9.1", async (input, init) => {
    const url = String(input);
    calls.push(url);
    if (url === latest) throw TypeError("network");
    if (url === api) {
      elapsed += 2_000;
      return Response.json(metadata);
    }
    assert.equal(init?.credentials, "omit");
    assert.equal(init?.redirect, "manual");
    if (url === first) {
      timers[2].abort(new DOMException("timeout", "TimeoutError"));
      init!.signal!.throwIfAborted();
    }
    assert.equal(url, second);
    assert.equal(init!.signal, timers[1].signal);
    return new Response(manifest);
  });
  assert.deepEqual(waits, [10_000, 8_000, 3_000]);
  assert.deepEqual(calls, [latest, api, first, second]);
  assert.deepEqual(result, release);
});

test("both manifest mirrors must match one pin and a caller cancellation stops the chain", async t => {
  configure(t, "multi");
  const [first, second] = automaticURLs(tagged);
  const calls: string[] = [];
  const check = (cancel: boolean, validSecond: boolean) => latestHostRelease("0.9.1", async input => {
    const url = String(input);
    calls.push(url);
    if (url === latest) throw TypeError("network");
    if (url === api) return Response.json(metadata);
    if (cancel) throw new DOMException("cancelled", "AbortError");
    return new Response(url === second && validSecond ? manifest : manifest.replace(release.digest, "0".repeat(64)));
  });
  assert.deepEqual(await check(false, true), release);
  assert.deepEqual(calls.splice(0), [latest, api, first, second]);
  await assert.rejects(check(false, false), /SHA-256/);
  assert.deepEqual(calls.splice(0), [latest, api, first, second]);
  await assert.rejects(check(true, false), /cancelled/);
  assert.deepEqual(calls, [latest, api, first]);
});

test("a broken signed CDN transfer cannot leak the redirect or switch the original tag", async t => {
  configure(t, "auto");
  const cdn = "https://release-assets.githubusercontent.com/manifest?signature=temporary";
  const calls: string[] = [];
  const check = (tagURL: string) => latestHostRelease("0.9.1", async input => {
    const url = String(input);
    calls.push(url);
    if (url === latest) return Response.redirect(tagURL);
    if (url === tagURL) return Response.redirect(cdn);
    if (url === cdn) return new Response(new ReadableStream({ start(c) { c.error(TypeError("reset")); } }));
    if (url === api) return Response.json(metadata);
    return new Response(manifest);
  });
  const wrong = tagged.replace(version, "0.9.5");
  await assert.rejects(check(wrong), /版本标签不符/);
  assert.deepEqual(calls.splice(0), [latest, wrong, cdn, api]);
  assert.deepEqual(await check(tagged), release);
  assert.deepEqual(calls.slice(0, 4), [latest, tagged, cdn, api]);
  assert.equal(calls.length, 5);
  assert.ok(calls[4].endsWith(tagged));
  assert.notEqual(new URL(calls[4]).origin, new URL(tagged).origin);
  assert.equal(new URL(calls[4]).search, "");
});

test("no mirror request without unique trusted release metadata, a matching tag, size and digest", async t => {
  configure(t);
  const badPins = [
    { name: "other.json" }, { state: "starter" }, { digest: null }, { digest: "sha1:abc" },
    { size: 0 }, { size: 16 * 1024 + 1 }, { browser_download_url: mirrorManifest },
    { browser_download_url: tagged + "?key=secret" }, { browser_download_url: tagged.replace(version, "0.9.1") },
  ];
  for (const response of [Response.redirect(mirror), new Response(null, { status: 403 }), new Response("invalid"),
    new Response(" ".repeat(1024 ** 2 + 1)), ...[
      { draft: true }, { prerelease: true }, { tag_name: "v0.10.0-beta" }, { html_url: "https://example.com" },
      { assets: [] }, { assets: [pin, pin] }, ...badPins.map(p => ({ assets: [{ ...pin, ...p }] })),
    ].map(fields => Response.json({ ...metadata, ...fields }))]) {
    const calls: string[] = [];
    await assert.rejects(latestHostRelease("0.9.1", async input => {
      calls.push(String(input));
      if (String(input) === latest) throw TypeError("network");
      return response;
    }));
    assert.deepEqual(calls, [latest, api]);
  }
});

test("a mirror cannot redirect, truncate, inflate or replace the pinned manifest", async t => {
  configure(t);
  for (const response of [Response.redirect(tagged), new Response(null, { status: 404 }),
    new Response(manifest.slice(1)), new Response(manifest + " "), new Response(manifest.replace(version, "9.99.9"))]) {
    const calls: string[] = [];
    await assert.rejects(latestHostRelease("0.9.1", async input => {
      calls.push(String(input));
      if (String(input) === latest) throw TypeError("network");
      return String(input) === api ? Response.json(metadata) : response;
    }), /镜像|SHA-256/);
    assert.deepEqual(calls, [latest, api, mirrorManifest]);
  }
});

test("a cancellation or GitHub-only configuration never spends a release API request", async t => {
  configure(t);
  for (const mode of ["auto", "multi", "github", "custom"]) {
    configureDownloadSources({ download_mode: mode, mirror_url: "https://github.com" });
    const calls: string[] = [];
    await assert.rejects(latestHostRelease("0.9.1", async url => {
      calls.push(String(url));
      if (mode === "auto" || mode === "multi") throw new DOMException("cancelled", "AbortError");
      throw TypeError("network");
    }), /network|cancelled/);
    assert.deepEqual(calls, [latest]);
  }
});

test("manual confirmation rechecks the official pin and rejects an archive change before staging", async t => {
  configure(t);
  const root = await stage();
  const calls: string[] = [];
  let activated = false, current = manifest;
  const updates = new HostUpdates(root, "0.9.1", () => { activated = true; }, async input => {
    const url = String(input);
    calls.push(url);
    if (url === latest) throw TypeError("offline");
    if (url === api) return Response.json({ ...metadata, assets: [
      { ...pin, digest: "sha256:" + createHash("sha256").update(current).digest("hex") },
    ] });
    assert.equal(url, mirrorManifest);
    return new Response(current);
  }, () => true);
  assert.equal((await updates.view()).checked, false);
  assert.equal(calls.length, 0);
  assert.equal((await updates.check()).latest?.version, version);
  current = manifest.replace(release.digest, "0".repeat(64));
  await updates.apply({ version, confirmed: true });
  for (let i = 0; i < 50 && !(await updates.view()).lastResult; i++) await delay(5);
  assert.match((await updates.view()).lastResult!.message, /发行版本或摘要已变化/);
  assert.deepEqual(calls, [latest, api, mirrorManifest, latest, api, mirrorManifest]);
  assert.equal(activated, false);
  assert.deepEqual(await readdir(root), []);
});

test("mirror redirects, size violations, corrupt bytes and interrupted streams restart on the original URL", async t => {
  configure(t);
  const cdn = "https://objects.githubusercontent.com/trusted?sig=temporary";
  const bad = [
    Response.redirect("https://objects.githubusercontent.com/untrusted"),
    new Response(null, { status: 404 }),
    new Response(new Uint8Array(archive), { headers: { "content-length": "1" } }),
    new Response(new Uint8Array(archive.length + 1)),
    new Response(new Uint8Array(archive.length - 1)),
    new Response(new Uint8Array(archive.length)),
    new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(archive.subarray(0, 3))); },
      pull(controller) { controller.error(TypeError("disconnected")); },
    })),
  ];
  for (const failure of bad) {
    const root = await stage();
    const calls: string[] = [];
    await stageHostRelease(release, root, async input => {
      const url = String(input);
      calls.push(url);
      if (url === mirrorURL) return failure;
      if (url === assetURL) return Response.redirect(cdn);
      return valid();
    });
    assert.deepEqual(calls, [mirrorURL, assetURL, cdn]);
    assert.equal(await readFile(join(root, "core/index.ts"), "utf8"), contents["core/index.ts"]);
  }
});

test("existing auto settings still start with GitHub and forward only the original URL after a stalled CDN", async t => {
  configure(t, "auto");
  const root = await stage();
  const cdn = "https://release-assets.githubusercontent.com/archive?signature=temporary";
  const calls: string[] = [];
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await stageHostRelease(release, root, async (input, init) => {
    const url = String(input);
    calls.push(url);
    if (url === assetURL) return Response.redirect(cdn);
    t.mock.timers.tick(10_000);
    init!.signal!.throwIfAborted();
    return valid();
  });
  assert.deepEqual(calls, [assetURL, cdn, "https://gh-proxy.org/" + assetURL]);
});

test("multi archive download tries both mirrors before GitHub and keeps signed CDN links private", async t => {
  configure(t, "multi");
  const [first, second] = automaticURLs(assetURL);
  const root = await stage();
  const cdn = "https://release-assets.githubusercontent.com/archive?signature=temporary";
  const calls: string[] = [];
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await stageHostRelease(release, root, async (input, init) => {
    const url = String(input);
    calls.push(url);
    if (url === first || url === second) {
      t.mock.timers.tick(6_000);
      init!.signal!.throwIfAborted();
    }
    if (url === assetURL) return Response.redirect(cdn);
    return valid();
  });
  assert.deepEqual(calls, [first, second, assetURL, cdn]);
  assert.equal(new URL(first).search, "");
  assert.equal(new URL(second).search, "");
});

test("a valid second mirror avoids an origin request and a failed staging write never retries a download", async t => {
  configure(t, "multi");
  const [first, second] = automaticURLs(assetURL);
  const calls: string[] = [];
  const root = await stage();
  await stageHostRelease(release, root, async url => {
    calls.push(String(url));
    return String(url) === first ? new Response(new Uint8Array(archive.length)) : valid();
  });
  assert.deepEqual(calls.splice(0), [first, second]);
  assert.equal(await readFile(join(root, "core/index.ts"), "utf8"), contents["core/index.ts"]);
  const destination = await stage();
  const occupied = join(destination, "package.json");
  await assert.rejects(stageHostRelease(release, destination, async url => {
    calls.push(String(url));
    await writeFile(occupied, "preserve this file", { flag: "wx" });
    return valid();
  }), { code: "EEXIST" });
  assert.equal(await readFile(occupied, "utf8"), "preserve this file");
  assert.deepEqual(calls, [first]);
});

test("a shared deadline or a cancellation during the second archive attempt leaves GitHub untouched", async t => {
  configure(t, "multi");
  const [first, second] = automaticURLs(assetURL);
  const root = await stage();
  for (const timeout of [false, true]) {
    const calls: string[] = [];
    const deadline = new AbortController();
    const timer = t.mock.method(AbortSignal, "timeout", () => deadline.signal);
    await assert.rejects(stageHostRelease(release, root, async (input, init) => {
      const url = String(input);
      calls.push(url);
      if (url === first) return new Response(null, { status: 503 });
      if (!timeout) throw new DOMException("cancelled", "AbortError");
      deadline.abort(new DOMException("timeout", "TimeoutError"));
      init!.signal!.throwIfAborted();
      return valid();
    }), timeout ? /timeout/ : /cancelled/);
    timer.mock.restore();
    assert.deepEqual(calls, [first, second]);
    assert.deepEqual(await readdir(root), []);
  }
});

test("invalid pins, cancellation and failed verification leave the staging area empty", async t => {
  configure(t);
  const root = await stage();
  const calls: string[] = [];
  const corrupt = async (input: string | URL) => {
    calls.push(String(input));
    return new Response(new Uint8Array(archive.length));
  };
  await assert.rejects(stageHostRelease({ ...release, url: mirrorURL }, root, corrupt), /来源/);
  assert.equal(calls.length, 0);
  await assert.rejects(stageHostRelease(release, root, async input => {
    calls.push(String(input));
    throw new DOMException("cancelled", "AbortError");
  }), /cancelled/);
  assert.deepEqual(calls.splice(0), [mirrorURL]);
  await assert.rejects(stageHostRelease(release, root, corrupt), /SHA-256/);
  assert.deepEqual(calls.splice(0), [mirrorURL, assetURL]);
  configureDownloadSources({ download_mode: "github" });
  await assert.rejects(stageHostRelease(release, root, corrupt), /SHA-256/);
  assert.deepEqual(calls, [assetURL]);
  assert.deepEqual(await readdir(root), []);
});
