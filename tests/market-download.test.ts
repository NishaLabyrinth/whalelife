/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { test } from "node:test";
import { configureDownloadSources, downloadCandidates, normalizeDownloadSettings } from "../core/download-sources.ts";
import { marketAsset, marketMetadata } from "../core/market-download.ts";

const raw = "https://raw.githubusercontent.com/iinukami/whalelife/main/market/";
const archive = "https://github.com/author/plugin/releases/download/v0.1.2/plugin-0.1.2.wlpkg.gz";
const prefixed = "https://gh-proxy.org/" + archive;
const signal = new AbortController().signal;
const urls = (src = archive) => downloadCandidates(new URL(src)).map(url => url.href);
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");

test("download settings route fixed assets only and reject ambiguous custom endpoints", () => {
  configureDownloadSources();
  assert.deepEqual(urls(), [prefixed, "https://ghfast.top/" + archive, archive]);
  configureDownloadSources({ download_mode: "auto" });
  assert.deepEqual(urls(), [archive, prefixed]);
  configureDownloadSources({ download_mode: "github" });
  assert.deepEqual(urls(), [archive]);
  configureDownloadSources({ download_mode: "mirror" });
  assert.deepEqual(urls(), [prefixed, archive]);
  configureDownloadSources();
  for (const url of [archive + "?credential=secret", archive + "#fragment", archive.replace("github.com", "user@github.com"),
    archive.replace("github.com", "github.com.example"), archive.replace("v0.1.2", "%2F"),
    archive.replace("releases/download/v0.1.2", "releases/latest/download"), raw + "catalog.json", raw + "official-releases.json",
    "https://release-assets.githubusercontent.com/test?signed=1", "https://api.openai.com/v1/models"]) {
    assert.deepEqual(urls(url), [url]);
  }
  configureDownloadSources({ download_mode: "custom", mirror_url: "https://example.org/files/" });
  assert.deepEqual(urls(), ["https://example.org/files" + new URL(archive).pathname, archive]);
  configureDownloadSources({ download_mode: "custom", mirror_url: "https://example.org/{url}" });
  assert.deepEqual(urls(), ["https://example.org/" + archive, archive]);
  for (const mirror_url of ["", "http://example.org", "https://a:b@example.org", "https://example.org/?key=x",
    "https://example.org#a", "https://example.org/../path", "https://example.org:bad", "https://example.org/{url}/x",
    "https://example.org/%2f"]) assert.throws(() => normalizeDownloadSettings({ download_mode: "custom", mirror_url }));
});

test("catalog and registry use official GitHub Contents only on transport failure or 5xx, never a mirror", async () => {
  configureDownloadSources({ download_mode: "custom", mirror_url: "https://not-an-authority.example" });
  for (const file of ["catalog.json", "official-releases.json"] as const) {
    const visited: string[] = [];
    const data = await marketMetadata(file, signal, async (input, init, purpose) => {
      assert.equal(purpose, "public-download");
      visited.push(String(input));
      assert.equal(init?.credentials, "omit");
      assert.equal(init?.redirect, "error");
      assert.equal(init?.referrerPolicy, "no-referrer");
      if (visited.length === 1) {
        if (file === "catalog.json") throw new TypeError("offline");
        return new Response(null, { status: 502 });
      }
      assert.equal(new Headers(init?.headers).get("accept"), "application/vnd.github.raw+json");
      return Response.json({ ok: true });
    });
    assert.deepEqual(visited, [raw + file, "https://api.github.com/repos/iinukami/whalelife/contents/market/" + file + "?ref=main"]);
    assert.equal(JSON.parse(data.toString()).ok, true);
  }
  for (const status of [403, 404, 429]) {
    let count = 0;
    await assert.rejects(marketMetadata("catalog.json", signal, async () => {
      count++; return new Response(null, { status });
    }));
    assert.equal(count, 1);
  }
  let count = 0;
  await assert.rejects(marketMetadata("official-releases.json", signal, async () => {
    count++; return new Response(new Uint8Array(2 * 1024 ** 2 + 1));
  }), /超过大小/);
  assert.equal(count, 1);
});

test("inventory and icon bytes must match the trusted digest even on fallback", async () => {
  configureDownloadSources();
  for (const kind of ["icon", "inventory"] as const) {
    const data = kind === "icon" ? Buffer.from("89504e470d0a1a0a00", "hex") : Buffer.from('{"owned":true}');
    const digest = hash(data);
    const visited: string[] = [];
    const file = kind === "icon" ? "assets/community-icons/" + digest + ".png" : "inventories/" + digest + ".json";
    assert.deepEqual(await marketAsset(kind, digest, signal, async (input, init, purpose) => {
      assert.equal(purpose, "public-download");
      visited.push(String(input));
      assert.equal(init?.redirect, "error");
      if (visited.length === 1) return new Response("bad");
      if (visited.length === 2) return Response.redirect("https://untrusted.example/");
      return new Response(data);
    }), data);
    assert.deepEqual(visited, ["https://gh-proxy.org/" + raw + file, "https://ghfast.top/" + raw + file, raw + file]);
    await assert.rejects(marketAsset(kind, digest, signal, async () => new Response("wrong")), /SHA-256/);
    await assert.rejects(marketAsset(kind, "../bad", signal), /摘要无效/);
  }
  const bad = Buffer.from("not an image");
  await assert.rejects(marketAsset("icon", hash(bad), signal, async () => new Response(bad)), /格式无效/);
});

test("shutdown doesn't start a backup request, and packaged icons require no network", async () => {
  configureDownloadSources();
  for (const kind of ["icon", "catalog"] as const) {
    const controller = new AbortController();
    let count = 0;
    const request = async () => { count++; controller.abort(); throw new TypeError("closed"); };
    await assert.rejects(kind === "icon" ? marketAsset("icon", "c".repeat(64), controller.signal, request) :
      marketMetadata("catalog.json", controller.signal, request), {name:"AbortError"});
    assert.equal(count, 1);
  }
  const file = (await readdir(new URL("../market/assets/community-icons/", import.meta.url))).find(f => f.endsWith(".png"))!;
  const png = await marketAsset("icon", file.slice(0, -4), signal, async () => assert.fail("unexpected request"));
  assert.equal(hash(png) + ".png", file);
  const { communityImage, manageIcon } = await import(new URL("../core/ui/community-icons.js", import.meta.url).href);
  const entry = { id: "test", repository: "https://github.com/author/test", icon: "assets/community-icons/" + file };
  const path = 'src="/api/market-icons/' + file + '"';
  assert.ok(communityImage(entry).includes(path));
  assert.ok(manageIcon({ publishedStore: { community: [entry] } }, entry).includes(path));
  assert.equal(communityImage({icon: "https://untrusted.example/" + file}), "");
});
