/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import type { TestContext } from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import type { ReviewedCommunityEntry } from "../core/community-packages.ts";

const base = "https://raw.githubusercontent.com/iinukami/whalelife/main/market/";
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Isolated GitHub responses. Only an ephemeral loopback console may receive real HTTP. */
export function marketplaceFixture(t: TestContext) {
  const fetchLocal = globalThis.fetch, downloads: string[] = [];
  const assets = new Map<string, Buffer>();
  const registryURL = base + "official-releases.json";
  assets.set(registryURL, readFileSync(new URL("../market/official-releases.json", import.meta.url)));
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port && url.port !== "9270")
      return fetchLocal(input, init);
    downloads.push(url.href);
    const data = assets.get(url.href);
    return data ? new Response(new Uint8Array(data)) : new Response(null, { status: 404 });
  });
  function publish(community: ReviewedCommunityEntry[]) {
    assets.set(base + "catalog.json", Buffer.from(JSON.stringify({ official: [], community })));
  }
  publish([]);
  function plugin(id: string, version = "1.0.0", dependencies: Record<string, string> = {}): ReviewedCommunityEntry {
    const repository = "https://github.com/fixture/" + id.replaceAll("/", "-");
    const assetUrl = repository + "/releases/download/v" + version + "/plugin.wlpkg.gz";
    const manifest = { id: id.split("/").at(-1), name: id, version, description: "synthetic plugin" };
    const files = [
      { path: "plugin.yaml", bytes: Buffer.from(JSON.stringify(manifest)) },
      { path: "index.ts", bytes: Buffer.from("export function apply() {}") },
    ];
    const header = Buffer.from(JSON.stringify({ format: 1, files: files.map(({ path, bytes }) =>
      ({ path, size: bytes.length, sha256: digest(bytes) })) }));
    const packed = gzipSync(Buffer.concat([header, Buffer.from("\n"), ...files.map(f => f.bytes)]));
    assets.set(assetUrl, packed);
    return { id, version, name: id, repository, installation: repository, description: "合成插件简介",
      dependencies: Object.keys(dependencies), verifiedReleases: [{ version, hostRange: "0.1.0", platform: "any", arch: "any",
        dependencies, assetUrl, sha256: digest(packed), sizeBytes: packed.length }] };
  }
  return { assets, registryURL, downloads, plugin, publish };
}
