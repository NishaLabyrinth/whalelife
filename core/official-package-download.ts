/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { createHash, randomUUID } from "node:crypto";
import { lstat, open, rename, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { downloadCandidates } from "./download-sources.ts";
import { digestFile, directoryAt } from "./official-package-files.ts";
import { networkFetch } from "./network-proxy.ts";

export interface OfficialAsset {
  repository: string;
  assetUrl: string;
  sizeBytes: number;
  sha256: string;
}

const cdns = new Set(["https://release-assets.githubusercontent.com", "https://objects.githubusercontent.com"]);
const redirects = new Set([301, 302, 303, 307, 308]);
// Absolute network bytes for this package, not a delta. A retry replaces the failed
// source's bytes. A verified cache hit contributes no bytes to the transfer.
type DownloadEvent = {
  stage: "downloading" | "verifying" | "cached" | "assembling";
  receivedBytes: number;
  totalBytes: number;
};
export type PackageDownloadProgress = (event: DownloadEvent) => void;
const pending = new Map<string, { work: Promise<void>; subscribe: (observer?: PackageDownloadProgress) => void }>();

function assetLocation(asset: OfficialAsset): URL {
  let repo: URL, url: URL;
  try {
    repo = new URL(asset.repository);
    url = new URL(asset.assetUrl);
  } catch {
    throw Error("GitHub 发行包地址无效。");
  }
  const repoPath = repo.pathname.replace(/\/$/, "");
  const prefix = repoPath + "/releases/download/";
  if (repo.origin !== "https://github.com" || repo.username || repo.password || repo.hash || repo.search ||
      !/^\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repoPath) ||
      url.origin !== repo.origin || url.username || url.password || url.hash || url.search ||
      !url.pathname.startsWith(prefix) || !/^[^/]+\/[^/]+$/.test(url.pathname.slice(prefix.length)) ||
      /%(?:2f|5c|25|00)/i.test(url.pathname)) {
    throw Error("发行包地址必须指向登记的 GitHub 仓库和具体发行版本。");
  }
  return url;
}

async function openAsset(source: URL, signal: AbortSignal, github: boolean): Promise<Response> {
  let url = source;
  for (let hops = 0; hops <= 5; hops++) {
    const response = await networkFetch(url, {
      redirect: "manual", credentials: "omit", referrerPolicy: "no-referrer",
      headers: { Accept: "application/octet-stream", "Accept-Encoding": "identity" }, signal,
    }, "public-download");
    if (response.status === 200 && response.body && !response.redirected) return response;
    await response.body?.cancel();
    if (!redirects.has(response.status)) throw Error(`获取 ${github ? "GitHub" : "镜像"} 发行包失败（HTTP ${response.status}）。`);
    if (!github) throw Error("拒绝镜像发行包重定向。");
    const location = response.headers.get("location");
    if (!location) throw Error("GitHub 发行包缺少重定向地址。");
    const next = new URL(location, url);
    if (next.username || next.password || !(cdns.has(next.origin) ||
        (next.origin === source.origin && next.pathname === source.pathname))) {
      throw Error("拒绝跳转到未登记的发行包下载地址。");
    }
    url = next;
  }
  throw Error("GitHub 发行包重定向次数过多。");
}

type Fingerprint = Pick<OfficialAsset, "sha256" | "sizeBytes">;
type Write = (chunk: Uint8Array) => Promise<void>;
type Populate = (write: Write, cache: string) => Promise<void>;
// Assembling a local archive reports the input downloads, never the recompressed output.
type Composition = { compose(write: Write, cache: string, report: PackageDownloadProgress): Promise<void> };
type CacheExtension = ".wlpkg.gz" | ".inventory.json";

// Only input/transfer failures can be repaired by changing sources. Filesystem failures are final.
class TransferError extends Error {}

async function populateCache(root: string, asset: Fingerprint, populate: Populate | Composition,
  extension: CacheExtension, report: PackageDownloadProgress) {
  const cache = (await directoryAt(root, ".artifacts/official-packages", true))!;
  const target = join(cache, asset.sha256 + extension);
  try {
    if (await digestFile(target, asset.sizeBytes) === asset.sha256) {
      report({ stage: "cached", receivedBytes: 0, totalBytes: 0 });
      return;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const temporary = join(cache, ".downloading-" + randomUUID());
  const file = await open(temporary, "wx", 0o600);
  const identity = await file.stat({ bigint: true });
  const ownTemporary = async () => {
    if (!await directoryAt(root, ".artifacts/official-packages")) return false;
    try {
      const current = await lstat(temporary, { bigint: true });
      return current.isFile() && current.dev === identity.dev && current.ino === identity.ino;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  };
  let published = false;
  try {
    try {
      const hash = createHash("sha256");
      let bytes = 0;
      const write: Write = async chunk => {
        bytes += chunk.byteLength;
        if (bytes > asset.sizeBytes) throw new TransferError("发行包超出已验证大小。");
        hash.update(chunk);
        await file.writeFile(chunk);
      };
      if (typeof populate === "function") {
        const totalBytes = asset.sizeBytes;
        report({ stage: "downloading", receivedBytes: 0, totalBytes });
        await populate(async chunk => {
          await write(chunk);
          report({ stage: "downloading", receivedBytes: bytes, totalBytes });
        }, cache);
        if (bytes === totalBytes) report({ stage: "verifying", receivedBytes: bytes, totalBytes });
      } else {
        await populate.compose(write, cache, report);
      }
      if (bytes !== asset.sizeBytes) throw new TransferError("发行包不完整。");
      if (hash.digest("hex") !== asset.sha256) throw new TransferError("发行包 SHA-256 校验失败。");
    } finally {
      await file.close();
    }
    if (!await ownTemporary()) throw Error("下载期间发行包临时文件已变化。");
    // Rename on the same volume publishes all verified bytes at once, including repairs of a broken cache.
    await rename(temporary, target);
    published = true;
  } finally {
    if (!published && await ownTemporary()) await unlink(temporary);
  }
}

/** Publish verified bytes under their content address, or reuse an already verified cache entry. */
export async function ensureCachedPackage(root: string, asset: Fingerprint, populate: Populate | Composition,
  extension: CacheExtension = ".wlpkg.gz", progress?: PackageDownloadProgress): Promise<void> {
  return ensureFromSources(root, asset, [populate], extension, undefined, progress);
}

async function ensureFromSources(root: string, asset: Fingerprint, sources: (Populate | Composition)[],
  extension: CacheExtension, shutdown?: AbortSignal, progress?: PackageDownloadProgress): Promise<void> {
  if (!/^[a-f0-9]{64}$/.test(asset.sha256) || !Number.isSafeInteger(asset.sizeBytes) || asset.sizeBytes <= 0) {
    throw Error("官方发行包大小或 SHA-256 无效。");
  }
  const host = resolve(root);
  const key = join(host, asset.sha256 + extension);
  const previous = pending.get(key);
  if (previous) {
    previous.subscribe(progress);
    return previous.work;
  }
  // Late callers share the transfer and immediately see its current byte count.
  const observers = new Set<PackageDownloadProgress>();
  let latest: DownloadEvent | undefined;
  function notify(observer: PackageDownloadProgress, event: DownloadEvent) {
    try { observer({ ...event }); } catch { /* Reporting must not interrupt a verified installation. */ }
  }
  function subscribe(observer?: PackageDownloadProgress) {
    if (!observer) return;
    observers.add(observer);
    if (latest) notify(observer, latest);
  }
  function report(event: DownloadEvent) {
    latest = event;
    for (const observer of [...observers]) notify(observer, event);
  }
  subscribe(progress);
  // One shared operation, but a fresh file and hash for each source, even after a partial read.
  async function attempt() {
    for (const [index, populate] of sources.entries()) {
      shutdown?.throwIfAborted();
      try { return await populateCache(host, asset, populate, extension, report); }
      catch (error) {
        shutdown?.throwIfAborted();
        if (!(error instanceof TransferError) || index === sources.length - 1) throw error;
      }
    }
    throw Error("没有可用的发行包下载地址。");
  }
  const work = attempt();
  pending.set(key, { work, subscribe });
  try { await work; }
  finally { pending.delete(key); }
}

/** Fetch only a release pinned by the local registry. Package files are unpacked separately by the installer. */
export async function ensureOfficialPackage(root: string, asset: OfficialAsset, shutdown?: AbortSignal,
  progress?: PackageDownloadProgress): Promise<void> {
  shutdown?.throwIfAborted();
  const original = assetLocation(asset);
  const candidates = downloadCandidates(original);
  const deadline = AbortSignal.timeout(30 * 60_000);
  const sources = candidates.map((source, index): Populate => async write => {
    const github = source.href === original.href;
    const label = github ? "GitHub" : "镜像";
    const controller = new AbortController();
    const idle = setTimeout(() => controller.abort(), 60_000).unref();
    const firstByte = index + 1 < candidates.length ? setTimeout(() => controller.abort(), 6_000).unref() : undefined;
    const signals = [controller.signal, deadline];
    if (shutdown) signals.push(shutdown);
    const signal = AbortSignal.any(signals);
    const failed = (error: unknown): never => {
      shutdown?.throwIfAborted();
      deadline.throwIfAborted();
      if (error instanceof Error && error.name === "AbortError" && !controller.signal.aborted) throw error;
      if (signal.aborted) throw new TransferError(`下载 ${label} 发行包超时，请重试。`);
      if (error instanceof Error && !(error instanceof TypeError)) throw new TransferError(error.message);
      throw new TransferError(`无法完整读取 ${label} 发行包，请检查网络后重试。`);
    };
    try {
      const response = await openAsset(source, signal, github).catch(failed);
      const length = response.headers.get("content-length");
      if (length !== null && (!/^\d+$/.test(length) || Number(length) !== asset.sizeBytes)) {
        await response.body!.cancel().catch(failed);
        throw new TransferError(`${label} 发行包大小与已验证版本不一致。`);
      }
      const reader = response.body!.getReader();
      try {
        while (true) {
          const chunk = await reader.read().catch(failed);
          shutdown?.throwIfAborted();
          if (chunk.done) break;
          clearTimeout(firstByte);
          idle.refresh();
          await write(chunk.value);
        }
      } finally {
        reader.releaseLock();
      }
    } finally {
      clearTimeout(firstByte);
      clearTimeout(idle);
      controller.abort();
    }
  });
  return ensureFromSources(root, asset, sources, ".wlpkg.gz", shutdown, progress);
}
