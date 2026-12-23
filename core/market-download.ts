/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { downloadCandidates } from "./download-sources.ts";
import { networkFetch, type NetworkFetch } from "./network-proxy.ts";

const market = "https://raw.githubusercontent.com/iinukami/whalelife/main/market/";
const api = "https://api.github.com/repos/iinukami/whalelife/contents/market/";
const options = { redirect: "error", cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" } as const;

async function bytes(response: Response, limit: number) {
  if (response.status !== 200 || !response.body || response.redirected) {
    await response.body?.cancel();
    throw Error("暂时无法核对主仓的发行资料。");
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); throw Error("主仓的发行资料超过大小限制。"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
}

// These two files authorize new code. Never trust a public or custom mirror for them.
// Reach the same branch via GitHub Contents only on transport failure or 5xx.
export async function marketMetadata(file: "catalog.json" | "official-releases.json", shutdown: AbortSignal,
    request: NetworkFetch = networkFetch) {
  const limit = (file === "catalog.json" ? 4 : 2) * 1024 ** 2;
  const signal = AbortSignal.any([shutdown, AbortSignal.timeout(8_000)]);
  signal.throwIfAborted();
  let response: Response | undefined;
  try {
    response = await request(market + file, { ...options, signal: AbortSignal.any([signal, AbortSignal.timeout(3_500)]) }, "public-download");
    if (response.status < 500) return await bytes(response, limit);
    await response.body?.cancel();
  } catch (error) {
    signal.throwIfAborted();
    if (response && !(error instanceof Error && (error.name === "TimeoutError" || error instanceof TypeError))) throw error;
  }
  signal.throwIfAborted();
  return bytes(await request(api + file + "?ref=main", {
    ...options, signal, headers: { Accept: "application/vnd.github.raw+json" },
  }, "public-download"), limit);
}

// The digest comes from the trusted catalog/registry, never from the download service.
export async function marketAsset(kind: "inventory" | "icon", digest: string, shutdown: AbortSignal,
    request: NetworkFetch = networkFetch) {
  const icon = kind === "icon", name = icon ? "社区插件图标" : "官方文件清单";
  if (!/^[0-9a-f]{64}$/.test(digest)) throw Error(name + "摘要无效。");
  const file = icon ? "assets/community-icons/" + digest + ".png" : "inventories/" + digest + ".json";
  const limit = icon ? 512 * 1024 : 32 * 1024 ** 2;
  function verify(data: Buffer) {
    if (data.length > limit || createHash("sha256").update(data).digest("hex") !== digest)
      throw Error(name + " SHA-256 校验失败。");
    if (icon && !data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) throw Error(name + "格式无效。");
    return data;
  }
  shutdown.throwIfAborted();
  try { return verify(await readFile(new URL("../market/" + file, import.meta.url))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const urls = downloadCandidates(new URL(market + file));
  for (const url of urls) {
    shutdown.throwIfAborted();
    const last = url === urls.at(-1);
    const signal = AbortSignal.any([shutdown, AbortSignal.timeout(last ? 12_000 : 4_000)]);
    try { return verify(await bytes(await request(url.href, { ...options, signal }, "public-download"), limit)); }
    catch (error) {
      shutdown.throwIfAborted();
      if (last) throw error;
    }
  }
  throw Error("无法下载" + name + "。");
}
