/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
/** Routing for public, digest-pinned artifacts only. Never a general fetch proxy. */
export type DownloadMode = "multi" | "auto" | "github" | "mirror" | "custom";
export const defaultDownloadMode: DownloadMode = "multi";
export interface DownloadSettings { download_mode?: DownloadMode; mirror_url?: string }
type Input = { download_mode?: unknown; mirror_url?: unknown };
const publicPrefix = "https://gh-proxy.org/";
const backupPrefix = "https://ghfast.top/";
const token = "/{url}";
// Keep standalone packaging tools and unconfigured library users on the original source.
let settings: Required<DownloadSettings> = { download_mode: "github", mirror_url: "" };

function normalizeMirror(value: unknown): string {
  if (value === undefined || value === "") return "";
  if (typeof value !== "string") throw Error("请填写有效的镜像地址。");
  const text = value.trim();
  if (!text) return "";
  const prefix = text.endsWith(token);
  const root = prefix ? text.slice(0, -token.length) : text;
  if (text.length > 512 || !/^https:\/\/[a-z0-9\[]/i.test(root) ||
      /[\s\\%?#@{}\x00-\x1f\x7f]/u.test(root) || /\/(?:\.{1,2})(?:\/|$)/.test(root))
    throw Error("镜像地址须为 HTTPS，不可包含凭据、查询参数或片段。");
  let url: URL;
  try { url = new URL(root); } catch { throw Error("请填写有效的 HTTPS 镜像地址。"); }
  if (!url.hostname || url.username || url.password || url.protocol !== "https:" || !/^\/[a-zA-Z0-9._~/-]*$/.test(url.pathname))
    throw Error("镜像地址须为 HTTPS，路径请使用字母、数字、点、短横线或下划线。");
  return url.href.replace(/\/+$/, "") + (prefix ? token : "");
}

export function normalizeDownloadSettings(input: Input = {}): Required<DownloadSettings> {
  // Keep explicitly saved preferences, including the original GitHub-first "auto".
  const mode = input.download_mode === undefined ? defaultDownloadMode : input.download_mode;
  if (mode !== "multi" && mode !== "auto" && mode !== "github" && mode !== "mirror" && mode !== "custom")
    throw Error("请选择有效的下载源。");
  const mirror_url = normalizeMirror(input.mirror_url);
  if (mode === "custom" && !mirror_url) throw Error("请填写自定义镜像地址。");
  return { download_mode: mode, mirror_url };
}

export function configureDownloadSources(input: Input = {}) {
  settings = normalizeDownloadSettings(input);
}

export function hasDownloadMirror() {
  return settings.download_mode !== "github" &&
    (settings.download_mode !== "custom" || new URL(settings.mirror_url).origin !== "https://github.com");
}

export function downloadCandidates(source: URL): URL[] {
  const { download_mode: mode, mirror_url } = settings;
  if (mode === "github" || source.username || source.password || source.href.includes("?") || source.href.includes("#")) return [source];
  // The caller verifies the original repository, version and digest first.
  const release = source.origin === "https://github.com" &&
    /^\/[\w-]+\/[\w.-]+\/releases\/download\/[^/]+\/[^/]+$/.test(source.pathname);
  const pinned = source.origin === "https://raw.githubusercontent.com" &&
    /^\/iinukami\/whalelife\/main\/market\/(?:inventories\/[a-f0-9]{64}\.json|assets\/community-icons\/[a-f0-9]{64}\.png)$/.test(source.pathname);
  if ((!release && !pinned) || /%(?:2f|5c|25|00)/i.test(source.pathname)) return [source];
  if (mode === "multi") return [new URL(publicPrefix + source.href), new URL(backupPrefix + source.href), source];
  const target = mode !== "custom" ? publicPrefix + source.href :
    mirror_url.endsWith(token) ? mirror_url.slice(0, -token.length) + "/" + source.href : mirror_url + source.pathname;
  const alternate = new URL(target);
  if (alternate.origin === source.origin) return [source];
  return mode === "auto" ? [source, alternate] : [alternate, source];
}
