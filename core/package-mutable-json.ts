/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { isDeepStrictEqual } from "node:util";

export const MAX_MUTABLE_JSON_BYTES = 1024 * 1024;
const persistent = new Set(["data", "config", "config.json", "config.yml", "config.yaml", "settings.json"]);
const reserved = /^(?:package|package-lock|npm-shrinkwrap|plugin|manifest|build|index|(?:ts|js)config(?:[.-].+)?)\.json$/i;
const executable = /\.(?:[cm]?[jt]sx?|node|wasm|exe|dll|bat|cmd|ps1|sh|py|lnk)\./i;

// Runtime data is created by the plugin, never shipped as part of its program.
// Check both lists together so that a directory cannot hide a reviewed JSON file.
export function runtimePaths(value: unknown, mutableJson: readonly string[] = []): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 32) throw Error("runtimePaths 必须是最多 32 个运行数据路径的列表。");
  const paths: string[] = [], spellings = new Map<string, string>();
  const leaves = new Set<string>();
  for (const [index, path] of [...value, ...mutableJson].entries()) {
    const runtime = index < value.length;
    if (typeof path !== "string" || path.length > 256) throw Error("运行数据路径必须是最多 256 个字符的相对路径。");
    const parts = path.split("/");
    if (runtime && (persistent.has(parts[0].toLowerCase()) ||
        parts.some(part => !/^\.?[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(part) ||
          /^(?:sub|node_modules|\.git|\.github|\.svn|\.hg)$/i.test(part) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|\.env)(?:\.|$)/i.test(part) ||
          /^(?:plugin\.ya?ml|plugin\.json)$/i.test(part) || reserved.test(part) ||
          executable.test(part + ".") || /\.(?:so|dylib|com|vbs|asar|jar|msi|scr|psm1|pyd)$/i.test(part))))
      throw Error("runtimePaths 包含不允许的运行数据路径。");
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join("/"), key = prefix.toLowerCase();
      if (spellings.has(key) && (spellings.get(key) !== prefix || i === parts.length || leaves.has(key)))
        throw Error("运行数据路径重复、大小写不一致或与其他审核路径冲突：" + path);
      spellings.set(key, prefix);
    }
    leaves.add(path.toLowerCase());
    if (runtime) paths.push(path);
  }
  return paths;
}

/** Validate review metadata independently of the archive and the installed filesystem. */
export function mutableJsonPaths(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 32) throw Error("mutableJson 必须是最多 32 个配置文件的路径列表。");
  const paths: string[] = [], spellings = new Map<string, string>();
  for (const path of value) {
    if (typeof path !== "string" || path.length > 256 || !path.endsWith(".json"))
      throw Error("mutableJson 仅允许长度不超过 256 的 .json 相对路径。");
    const parts = path.split("/");
    if (persistent.has(parts[0].toLowerCase()) || reserved.test(parts.at(-1)!) || executable.test(path) ||
        parts.some(part => !/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(part) ||
          /^(?:sub|node_modules)$/i.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))
      throw Error("mutableJson 包含不允许的配置文件路径。");
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join("/"), key = prefix.toLowerCase();
      if (spellings.has(key) && (spellings.get(key) !== prefix || i === parts.length || paths.includes(prefix)))
        throw Error("mutableJson 路径重复或文件名冲突。");
      spellings.set(key, prefix);
    }
    paths.push(path);
  }
  return paths;
}

type JsonObject = Record<string, unknown>;
function object(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fieldCount(value: unknown, depth = 0): number {
  if (value === null || typeof value !== "object") return 0;
  if (depth >= 64) throw Error();
  let count = Array.isArray(value) ? 0 : Object.keys(value).length;
  for (const child of Object.values(value)) count += fieldCount(child, depth + 1);
  return count;
}

function losslessNumber(token: string) {
  const n = Number(token);
  if (!Number.isFinite(n) || Object.is(n, -0) || (Number.isInteger(n) && !Number.isSafeInteger(n))) return false;
  if (token === String(n)) return true;
  // Equivalent spellings such as 1.00 and 1e0 are fine. Reject digits lost to rounding.
  const digits = (s: string) => s.split(/[eE]/, 1)[0].replace(/[.-]/g, "").replace(/^0+/, "").replace(/0+$/, "");
  return token.length <= 128 && digits(token) === digits(String(n));
}

function parse(bytes: Buffer, path: string): JsonObject {
  if (bytes.length > MAX_MUTABLE_JSON_BYTES) throw Error("插件配置超过 1 MiB，无法安全合并：" + path);
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const value = JSON.parse(text);
    if (!object(value)) throw Error();
    // JSON.parse silently drops duplicate keys (including escaped equivalents). In valid
    // JSON each colon outside a string must correspond to one surviving object field.
    let fields = fieldCount(value);
    for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|:|-?\d[\d.eE+-]*/g)) {
      if (token === ":") fields--;
      else if (token[0] !== '"' && !losslessNumber(token)) throw Error();
    }
    if (fields !== 0) throw Error();
    return value;
  } catch {
    // Parser exceptions may include private keys and values.
    throw Error("插件配置必须是可无损读取、无重复字段的 UTF-8 JSON 对象，嵌套最多 64 层：" + path);
  }
}

export function validateMutableJson(bytes: Buffer, path: string): void {
  parse(bytes, path);
}

function field(value: unknown, key: string) {
  return object(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}
function kind(value: unknown) {
  return value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
}

function merge(old: unknown, local: unknown, next: unknown, path: string): unknown {
  // Only undefined denotes a missing key. An explicit null is a value.
  if (isDeepStrictEqual(local, old)) return next;
  if (local === undefined) return undefined;
  if (next === undefined) {
    if (old === undefined) return local;
    throw Error("新版删除了本机已修改的字段，无法安全合并配置：" + path);
  }
  if (kind(local) !== kind(next)) throw Error("本机配置与新版字段类型冲突，无法安全合并：" + path);
  if (!object(local) || !object(next)) return local;
  const entries: [string, unknown][] = [];
  for (const key of new Set([...Object.keys(next), ...Object.keys(local)])) {
    const merged = merge(field(old, key), field(local, key), field(next, key), path);
    if (merged !== undefined) entries.push([key, merged]);
  }
  // Treat even names inherited from Object.prototype as ordinary own properties.
  return Object.fromEntries(entries);
}

export function mergeMutableJson(previous: Buffer, local: Buffer, next: Buffer, path: string): Buffer {
  const old = parse(previous, path), current = parse(local, path), incoming = parse(next, path);
  const result = merge(old, current, incoming, path);
  if (isDeepStrictEqual(result, incoming)) return next;
  if (isDeepStrictEqual(result, current)) return local;
  const bytes = Buffer.from(JSON.stringify(result));
  if (bytes.length > MAX_MUTABLE_JSON_BYTES) throw Error("合并后的插件配置超过 1 MiB：" + path);
  return bytes;
}
