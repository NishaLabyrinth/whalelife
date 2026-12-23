/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { downloadCandidates, hasDownloadMirror } from "./download-sources.ts";
import { networkFetch, type NetworkFetch } from "./network-proxy.ts";

const repository = "https://github.com/iinukami/whalelife";
export const hostManifestName = "whalelife-update.json";
const manifestURL = repository + "/releases/latest/download/" + hostManifestName;
const latestAPI = "https://api.github.com/repos/iinukami/whalelife/releases/latest";
const manifestLimit = 16 * 1024;
const githubCDNs = new Set(["https://release-assets.githubusercontent.com", "https://objects.githubusercontent.com"]);
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const compressedLimit = 40 * 1024 ** 2;
const expandedLimit = 120 * 1024 ** 2;
const headerLimit = 2 * 1024 ** 2;
const unzip = promisify(gunzip);
export interface HostRelease { version: string; url: string; digest: string; size: number }
export class GitHubReleaseQueryError extends Error {}

export function hostAssetName(version: string) {
  if (!versionPattern.test(version)) throw Error("本体版本号无效");
  return `whalelife-v${version}.wlhost.gz`;
}
function downloadURL(version: string) {
  return `${repository}/releases/download/v${version}/${hostAssetName(version)}`;
}
function validateRelease(release: HostRelease) {
  if (!versionPattern.test(release.version) || release.url !== repository + "/releases/tag/v" + release.version ||
      !/^[a-f0-9]{64}$/.test(release.digest) || !Number.isSafeInteger(release.size) ||
      release.size <= 0 || release.size > compressedLimit) throw Error("本体发行附件大小、来源或 SHA-256 无效");
}
async function boundedBytes(response: Response, limit: number, source = "GitHub", onChunk?: () => void) {
  if (!response.body) throw Error(`${source} 响应为空`);
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, total);
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {}); // A rejected cancellation must not turn a size violation into a network retry.
        throw Error(`${source} 响应超过大小上限`);
      }
      onChunk?.();
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
}

async function githubAccessMessage(response: Response) {
  const exhausted = response.headers.get("x-ratelimit-remaining") === "0";
  const retry = response.headers.get("retry-after") ?? "";
  const retrySeconds = /^\d{1,10}$/.test(retry) ? Number(retry) : undefined;
  let limited = response.status === 429 || exhausted || retrySeconds !== undefined;
  if (limited) {
    await response.body?.cancel();
  } else if (response.body) {
    // GitHub can report a secondary limit only in the JSON message.
    try {
      const { message } = JSON.parse((await boundedBytes(response, 16 * 1024)).toString("utf8"));
      limited = typeof message === "string" && /\brate limit(?:ed|ing)?\b/i.test(message);
    } catch { /* An unreadable 403 still means access was denied. */ }
  }
  const alternative = "也可查看「GitHub 正式发行版」。";
  if (!limited) return "GitHub 拒绝了本次版本查询（HTTP 403）。请稍后再试，" + alternative;
  const now = Date.now();
  const reset = response.headers.get("x-ratelimit-reset") ?? "";
  const retryAt = retrySeconds !== undefined ? now + retrySeconds * 1000 :
    exhausted && /^\d{1,10}$/.test(reset) ? Number(reset) * 1000 : 0;
  const time = retryAt > now ? new Date(retryAt).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }) : "";
  return "GitHub 暂时限制了更新查询。" + (time ? `请在北京时间 ${time} 后再试，` : "请稍后再试，") + alternative;
}

function requestAsset(url: string | URL, signal: AbortSignal, request: NetworkFetch) {
  return request(url, { redirect: "manual", credentials: "omit", referrerPolicy: "no-referrer",
    headers: { Accept: "application/octet-stream", "Accept-Encoding": "identity" }, signal });
}

const redirects = new Set([301, 302, 303, 307, 308]);

/** Follow only redirects issued for an already pinned release asset. */
async function fetchAsset(source: string, signal: AbortSignal, request: NetworkFetch) {
  let url = new URL(source);
  for (let i = 0; i < 6; i++) {
    const response = await requestAsset(url, signal, request);
    const location = response.headers.get("location");
    if (!redirects.has(response.status) || !location) return response;
    const next = URL.parse(location, url);
    await response.body?.cancel().catch(() => {});
    if (!next || next.username || next.password || !(githubCDNs.has(next.origin) || next.href === source))
      throw Error("拒绝跳转至非 GitHub 发行附件地址");
    url = next;
  }
  throw Error("GitHub 发行附件重定向次数过多");
}

async function manifestFailure(response: Response): Promise<never> {
  if (response.status === 403 || response.status === 429)
    throw new GitHubReleaseQueryError(await githubAccessMessage(response));
  await response.body?.cancel();
  if (response.status === 404)
    throw new GitHubReleaseQueryError("GitHub 正式发行版缺少更新清单，请稍后再试或查看「GitHub 正式发行版」。");
  throw new GitHubReleaseQueryError(`GitHub 发行服务返回 HTTP ${response.status}，请稍后再试。`);
}

/** Only GitHub can pin the manifest. A mirror may deliver bytes but cannot choose a release. */
async function mirroredManifest(request: NetworkFetch, expectedVersion?: string) {
  // Together with the original 10 s attempt, stay inside the console's 20 s check timeout.
  const budget = 8_000;
  const expires = performance.now() + budget;
  const signal = AbortSignal.timeout(budget);
  const metadata = await request(latestAPI, {
    redirect: "manual", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal,
    headers: { Accept: "application/vnd.github+json", "Accept-Encoding": "identity" },
  });
  if (metadata.status !== 200 || metadata.redirected) return manifestFailure(metadata);
  const raw = await boundedBytes(metadata, 1024 * 1024);
  let info;
  try { info = JSON.parse(raw.toString("utf8")); }
  catch { throw Error("GitHub 正式发行版信息 JSON 无效"); }
  const tag = info?.tag_name;
  const version = typeof tag === "string" && tag.startsWith("v") ? tag.slice(1) : "";
  if (!versionPattern.test(version) || (expectedVersion && version !== expectedVersion) ||
      info.draft !== false || info.prerelease !== false || !Array.isArray(info.assets) ||
      info.html_url !== repository + "/releases/tag/" + tag)
    throw Error("GitHub 正式发行版信息与官方仓库或版本标签不符");
  const matches = info.assets.filter((asset: { name?: unknown } | null) => asset?.name === hostManifestName);
  const asset = matches[0];
  const official = `${repository}/releases/download/${tag}/${hostManifestName}`;
  if (matches.length !== 1 || asset.state !== "uploaded" || asset.browser_download_url !== official ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > manifestLimit ||
      typeof asset.digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(asset.digest))
    throw Error("GitHub 未提供可校验的官方更新清单");
  // GitHub has already been tried. Split the remaining time after its API response
  // between mirrors, checking each fresh copy against the same trusted digest.
  const mirrors = downloadCandidates(new URL(official)).filter(url => url.href !== official);
  for (const [index, mirror] of mirrors.entries()) {
    signal.throwIfAborted();
    const remaining = mirrors.length - index;
    const slice = Math.max(1, Math.floor((expires - performance.now()) / remaining));
    const attempt = remaining === 1 ? signal : AbortSignal.any([signal, AbortSignal.timeout(slice)]);
    try {
      const response = await requestAsset(mirror, attempt, request);
      if (response.status !== 200 || response.redirected) {
        await response.body?.cancel();
        throw Error(`获取更新清单镜像失败（HTTP ${response.status}）`);
      }
      const bytes = await boundedBytes(response, asset.size, "镜像");
      attempt.throwIfAborted();
      if (bytes.length !== asset.size || "sha256:" + createHash("sha256").update(bytes).digest("hex") !== asset.digest)
        throw Error("更新清单与 GitHub 提供的大小或 SHA-256 不符");
      return { version, bytes };
    } catch (error) {
      signal.throwIfAborted();
      if (remaining === 1 || (error instanceof Error && error.name === "AbortError" && !attempt.aborted)) throw error;
    }
  }
  throw Error("没有可用的更新清单镜像");
}

async function readManifest(request: NetworkFetch) {
  // 检查本体更新读的是公开清单（无凭据、无请求体，版本与摘要仍由官方正式标签校验）：
  // 和发行包一样标明用途，用户打开直连回退开关时，代理连不上也能改直连。
  const requestDownload: NetworkFetch = (input, init) => request(input, init, "public-download");
  const signal = AbortSignal.timeout(10_000);
  function fallback(error: unknown, version?: string) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || (signal.aborted && error.name === "AbortError"));
    if (!hasDownloadMirror() || !(error instanceof TypeError || timedOut)) throw error;
    return mirroredManifest(requestDownload, version);
  }
  let latest;
  try { latest = await requestAsset(manifestURL, signal, requestDownload); }
  catch (error) { return fallback(error); }
  if (!redirects.has(latest.status) && latest.status !== 200) return manifestFailure(latest);
  await latest.body?.cancel();
  const location = latest.headers.get("location");
  if (!redirects.has(latest.status) || !location) throw Error("更新清单缺少正式版本标签");
  const tagged = new URL(location, manifestURL);
  const version = tagged.pathname.split("/").at(-2)?.slice(1) ?? "";
  if (!versionPattern.test(version) || tagged.href !== `${repository}/releases/download/v${version}/${hostManifestName}`)
    throw Error("更新清单必须来自官方仓库的正式版本标签");
  let response;
  try { response = await fetchAsset(tagged.href, signal, requestDownload); }
  catch (error) { return fallback(error, version); }
  if (response.status !== 200) return manifestFailure(response);
  try { return { version, bytes: await boundedBytes(response, manifestLimit) }; }
  catch (error) { return fallback(error, version); }
}

export async function latestHostRelease(current: string, request: NetworkFetch = networkFetch): Promise<HostRelease | null> {
  if (!versionPattern.test(current)) throw Error("当前本体版本号无效");
  const { version, bytes } = await readManifest(request);
  let manifest;
  try { manifest = JSON.parse(bytes.toString("utf8")); }
  catch { throw Error("本体更新清单 JSON 无效"); }
  if (manifest?.format !== 1 || manifest.version !== version || typeof manifest.sha256 !== "string" ||
      Object.keys(manifest).length !== 4) throw Error("本体更新清单格式或版本与正式标签不符");
  const release = { version, url: repository + "/releases/tag/v" + version, size: manifest.size, digest: manifest.sha256 };
  validateRelease(release);
  const parts = current.split(".").map(Number);
  const difference = version.split(".").map((v, i) => Number(v) - parts[i]).find(n => n !== 0) ?? 0;
  return difference > 0 ? release : null;
}

async function download(release: HostRelease, request: NetworkFetch) {
  // The exact archive version, size and digest come from the verified manifest.
  // 发行包属于明确的公开下载：只有用户打开直连回退开关时才会在代理连不上时改直连。
  const requestDownload: NetworkFetch = (input, init) => request(input, init, "public-download");
  const original = downloadURL(release.version);
  const candidates = downloadCandidates(new URL(original));
  const deadline = AbortSignal.timeout(180_000);
  for (const [index, source] of candidates.entries()) {
    const github = source.href === original;
    const fallback = index + 1 < candidates.length;
    const controller = new AbortController();
    const firstByte = fallback ? setTimeout(() => controller.abort(), 6_000).unref() : undefined;
    const idle = fallback ? setTimeout(() => controller.abort(), 60_000).unref() : undefined;
    const signal = AbortSignal.any([deadline, controller.signal]);
    try {
      // Only the original URL can redirect to a signed GitHub CDN location.
      const response = github ? await fetchAsset(original, signal, requestDownload) : await requestAsset(source, signal, requestDownload);
      if (response.status !== 200 || response.redirected) {
        await response.body?.cancel();
        throw Error(`获取本体发行包失败（HTTP ${response.status}）`);
      }
      const length = response.headers.get("content-length");
      if (length !== null && (!/^\d+$/.test(length) || Number(length) !== release.size)) {
        await response.body?.cancel();
        throw Error("本体发行包大小与更新清单不一致");
      }
      const bytes = await boundedBytes(response, release.size, github ? "GitHub" : "镜像", () => {
        clearTimeout(firstByte);
        idle?.refresh();
      });
      signal.throwIfAborted();
      if (bytes.length !== release.size || createHash("sha256").update(bytes).digest("hex") !== release.digest)
        throw Error("本体发行包大小或 SHA-256 校验失败");
      return bytes;
    } catch (error) {
      if (!fallback || deadline.aborted ||
          (error instanceof Error && error.name === "AbortError" && !controller.signal.aborted)) throw error;
    } finally {
      clearTimeout(firstByte);
      clearTimeout(idle);
      controller.abort();
    }
  }
  throw Error("没有可用的本体发行包下载地址");
}

export const hostReleaseRootFiles = ["package.json", "package-lock.json", "LICENSE", "LICENSE-ADDITIONAL", "NOTICE.md", "THIRD_PARTY_NOTICES.md"];
const roots = new Set(hostReleaseRootFiles);
export function hostProgramPath(path: string) {
  if (typeof path !== "string" || path.length > 650 || !path.split("/").every(part =>
      /^[\w@+-][\w.@+-]{0,159}$/.test(part) && !part.endsWith(".") &&
      !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part))) return false;
  return roots.has(path) || path.startsWith("core/") || path.startsWith("market/") || path.startsWith("node_modules/");
}

/** Validate the entire inventory and locked dependencies before the first filesystem write. */
export function decodeHostArchive(raw: Buffer, version: string) {
  const end = raw.subarray(0, headerLimit + 1).indexOf(10);
  if (end < 0 || raw.length > expandedLimit) throw Error("本体包清单过大或不完整");
  const header = JSON.parse(raw.subarray(0, end).toString("utf8"));
  if (header?.format !== 1 || header.version !== version || !Array.isArray(header.files) || header.files.length > 10_000)
    throw Error("本体包格式或版本不匹配");
  const files = new Map<string, Buffer>(), spelling = new Map<string, string>(), directories = new Set<string>();
  let offset = end + 1;
  for (const item of header.files) {
    const path = item?.path, size = item?.size;
    if (!hostProgramPath(path) || !Number.isSafeInteger(size) || size < 0 || size > 32 * 1024 ** 2 ||
        offset + size > raw.length) throw Error("本体包包含无效文件或路径");
    const parts = path.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join("/"), key = prefix.toLowerCase();
      if ((spelling.has(key) && spelling.get(key) !== prefix) || files.has(prefix) ||
          (i === parts.length && directories.has(prefix))) throw Error("本体包文件名冲突");
      spelling.set(key, prefix);
      if (i < parts.length) directories.add(prefix);
    }
    files.set(path, raw.subarray(offset, offset + size));
    offset += size;
  }
  if (offset !== raw.length || ![...roots, "core/index.ts", "market/catalog.json", "market/official-releases.json"].every(p => files.has(p)))
    throw Error("本体包缺少必需文件或长度不符");
  const pkg = JSON.parse(files.get("package.json")!.toString("utf8"));
  const lock = JSON.parse(files.get("package-lock.json")!.toString("utf8"));
  if (pkg.name !== "whalelife" || pkg.version !== version || lock.name !== pkg.name || lock.version !== version ||
      lock.lockfileVersion !== 3 || lock.packages?.[""]?.version !== version) throw Error("本体文件与发行版本不一致");
  const packages = new Set<string>();
  for (const [dir, spec] of Object.entries<any>(lock.packages)) {
    if (!dir || spec.dev) continue;
    const manifest = files.get(dir + "/package.json");
    if (!manifest && spec.optional) continue;
    if (!dir.startsWith("node_modules/") || !manifest || JSON.parse(manifest.toString("utf8")).version !== spec.version)
      throw Error("本体包缺少锁定的运行依赖，或依赖版本不匹配");
    packages.add(dir);
  }
  for (const path of files.keys()) {
    if (!path.startsWith("node_modules/")) continue;
    const parts = path.split("/"), start = parts.lastIndexOf("node_modules") + 1;
    const end = start + (parts[start]?.startsWith("@") ? 2 : 1);
    if (end >= parts.length || !packages.has(parts.slice(0, end).join("/"))) throw Error("本体包包含未锁定的依赖");
  }
  for (const name of Object.keys(pkg.dependencies ?? {})) {
    if (!packages.has("node_modules/" + name)) throw Error("本体包缺少直接运行依赖");
  }
  return files;
}

/** The supervisor exclusively owns the fresh staging directory and discards it on any failure. */
export async function stageHostRelease(release: HostRelease, destination: string, request: NetworkFetch = networkFetch): Promise<void> {
  validateRelease(release);
  const root = resolve(destination);
  if (resolve(await realpath(root)) !== root || !(await lstat(root)).isDirectory() || (await readdir(root)).length)
    throw Error("本体发行包需要独立、空的暂存目录");
  const raw = await unzip(await download(release, request), { maxOutputLength: expandedLimit });
  const files = decodeHostArchive(raw, release.version);
  for (const [path, bytes] of files) {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    if (resolve(await realpath(dirname(target))) !== dirname(target)) throw Error("本体暂存目录包含链接");
    await writeFile(target, bytes, { flag: "wx" });
  }
}
