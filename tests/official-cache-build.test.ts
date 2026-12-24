/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { temporaryDirectory } from "./temporary-directory.ts";

const tool = new URL("../market/tools/cache-official.mjs", import.meta.url);
const { cacheBuild } = await import(tool.href);
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

async function fixture(id = "qq") {
  const root = await temporaryDirectory("whale-official-cache-");
  const checkout = join(root, "source"), dist = join(checkout, "dist", id), cache = join(root, "packages");
  await mkdir(dist, { recursive: true });
  await mkdir(cache);
  const git = (...args: string[]) => execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "--quiet");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@invalid.example", "-c", "commit.gpgsign=false",
    "commit", "--allow-empty", "--quiet", "-m", "fixture");
  const release = { version: "0.29.0", sourceCommit: git("rev-parse", "HEAD") };
  const files: Record<string, string> = {};
  for (const file of ["plugin.yaml", "index.ts", "LICENSE", "NOTICE.md", "THIRD_PARTY_NOTICES.md"]) {
    await writeFile(join(dist, file), file);
    files[file] = hash(file);
  }
  const build = async (platform?: string, mode?: string, version = release.version) =>
    writeFile(join(dist, "BUILD.json"), JSON.stringify({ platform, mode, version, files }));
  const plugin = { id };
  const pack = (platform: string, arch: string) =>
    cacheBuild({ plugin, release: { ...release, platform, arch }, checkout, cache });
  return { root, checkout, cache, build, pack, release, plugin };
}

test("cache builder refuses a program file in a reviewed runtime path before writing the archive", async () => {
  const f = await fixture("games");
  await f.build();
  await assert.rejects(cacheBuild({ ...f, release: { ...f.release, runtimePaths: ["NOTICE.md"] } }), /runtimePaths/);
  assert.deepEqual(await readdir(f.cache), []);
});

test("QQ packages must match the exact platform, architecture and connection mode before caching", async () => {
  const f = await fixture();
  for (const [platform, arch, mode] of [
    ["win32", "x64", "desktop"], ["linux", "x64", "external"], ["linux", "arm64", "external"],
  ]) {
    const target = platform + "-" + arch;
    const before = await readdir(f.cache);
    for (const [actual, kind] of [[undefined, mode], [target, undefined],
      [target, mode === "desktop" ? "external" : "desktop"],
      [platform + (arch === "x64" ? "-arm64" : "-x64"), mode],
      [(platform === "linux" ? "win32" : "linux") + "-" + arch, mode]]) {
      await f.build(actual, kind);
      await assert.rejects(f.pack(platform, arch), /QQ 构建平台或模式/);
    }
    assert.deepEqual(await readdir(f.cache), before);
    await f.build(target, mode);
    const result = await f.pack(platform, arch);
    const bytes = await readFile(join(f.cache, result.sha256 + ".wlpkg.gz"));
    assert.equal(hash(bytes), result.sha256);
    const raw = gunzipSync(bytes), header = JSON.parse(raw.subarray(0, raw.indexOf(10)).toString());
    assert.equal(header.files.length, 6);
    assert.equal(header.files[0].path, "BUILD.json");
    const start = raw.indexOf(10) + 1;
    const manifest = JSON.parse(raw.subarray(start, start + header.files[0].size).toString());
    assert.equal(manifest.platform, target);
    assert.equal(manifest.mode, mode);
  }
  for (const [platform, arch] of [["win32", "arm64"], ["darwin", "x64"], ["linux", "ia32"]]) {
    await f.build(platform + "-" + arch, "external");
    await assert.rejects(f.pack(platform, arch), /QQ 构建平台或模式/);
  }
  await f.build("win32-x64", "desktop", "0.28.0");
  await assert.rejects(f.pack("win32", "x64"), /版本不匹配/);
});

test("cross-build CLI selects only a verified target and rechecks the published hash", async () => {
  const f = await fixture();
  await f.build("linux-arm64", "external");
  const result = await f.pack("linux", "arm64");
  const script = join(f.root, "market/tools/cache-official.mjs");
  await mkdir(join(f.root, "market/tools"), { recursive: true });
  await copyFile(tool, script);
  const register = (sha256: string) => writeFile(join(f.root, "market/official-releases.json"), JSON.stringify({
    plugins: [{ ...f.plugin, verifiedReleases: [{ ...f.release, platform: "linux", arch: "arm64", ...result, sha256 }] }],
  }));
  const run = (target: string) => execFileSync(process.execPath, [script, "qq", f.checkout, f.cache, "--target=" + target],
    { encoding: "utf8", stdio: "pipe" });
  await register(result.sha256);
  assert.ok(run("linux-arm64").includes(result.sha256));
  assert.throws(() => run("linux-x64"), /没有为目标平台核验/);
  assert.throws(() => run("win32-arm64"), /用法/);
  await register("0".repeat(64));
  assert.throws(() => run("linux-arm64"), /已核验发行物不同/);
  assert.deepEqual(await readdir(f.cache), [result.sha256 + ".wlpkg.gz"]);
});

test("other official plugins retain their existing platform-independent build format", async () => {
  const f = await fixture("fixture");
  await f.build();
  assert.equal((await f.pack("linux", "arm64")).fileCount, 6);
});
