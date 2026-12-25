/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compatibleHostFloor, compareVersions } from "../core/package-host-range.ts";
import { officialUpdateEntries } from "../core/official-update-registry.ts";

const { catalog, checkOfficialPlugin, checkCommunitySettings } =
  await import(new URL("../market/tools/check-official.mjs", import.meta.url).href);
const registry = JSON.parse(readFileSync(new URL("../market/official-releases.json", import.meta.url), "utf8"));
function fixture(id: string) {
  const plugin = registry.plugins.find((p: {id: string}) => p.id === id);
  const source = plugin.verifiedReleases.find((r: {platform: string; arch: string; delivery: string}) =>
    r.platform === "win32" && r.arch === "x64" && r.delivery === "github-release");
  const windows = { ...source, hostRange: "0.1.8" };
  const linux = { ...windows, platform: "linux", hostRange: "0.1.19", verification: "Linux x64 trial" };
  const card = catalog.official.find((p: {id: string}) => p.id === id);
  const check = (...verifiedReleases: unknown[]) => checkOfficialPlugin({ ...plugin, verifiedReleases }, { ...card, version: windows.version });
  return { plugin, windows, linux, check };
}

test("market requires the same mutable settings on all targets of one community archive", () => {
  const paths = ["game-settings.json", "gm-settings.json"];
  const windows = { version: "1.0.0", platform: "win32", sha256: "a".repeat(64), mutableJson: paths };
  const linux = { ...windows, platform: "linux" };
  const check = (second: unknown) => checkCommunitySettings({ id: "games/sample", verifiedReleases: [windows, second] });
  check({ ...linux, mutableJson: paths.toReversed() });
  check({ ...linux, sha256: "b".repeat(64), mutableJson: undefined });
  assert.throws(() => check({ ...linux, mutableJson: undefined }), /mutableJson/);
  assert.throws(() => check({ ...linux, mutableJson: paths.slice(1) }), /mutableJson/);
});

test("runtime paths belong to a reviewed archive, independent of target platform and path order", () => {
  const windows = { version: "1.0.0", sha256: "a".repeat(64), runtimePaths: ["desktop/logs", "shots"] };
  const check = (second: unknown) => checkCommunitySettings({ id: "sample", verifiedReleases: [windows, second] });
  check({ ...windows, runtimePaths: ["shots", "desktop/logs"] });
  check({ ...windows, sha256: "b".repeat(64), runtimePaths: ["shots"] });
  assert.throws(() => check({ ...windows, runtimePaths: ["shots"] }), /runtimePaths/);
  assert.throws(() => check({ ...windows, runtimePaths: undefined }), /runtimePaths/);
});

test("official runtime paths must be separate from every packaged file", () => {
  const { windows, check } = fixture("games");
  check({ ...windows, runtimePaths: ["shots", "desktop/window.json"] });
  const inventory = JSON.parse(readFileSync(new URL("../market/inventories/" + windows.inventorySha256 + ".json", import.meta.url), "utf8"));
  const nested = inventory.files.find((f: {path:string}) => f.path.includes("/")).path;
  for (const path of [nested, nested.toUpperCase(), nested + "/logs", nested.split("/")[0]]) {
    assert.throws(() => check({ ...windows, runtimePaths: [path] }), /runtimePaths/);
  }
});

test("market rejects mutable settings missing from the reviewed official inventory", () => {
  const { windows, check } = fixture("games");
  assert.throws(() => check({ ...windows, mutableJson: ["missing-defaults.json"] }), /mutableJson/);
});

test("one official archive can be reviewed for distinct platforms in any order", () => {
  const { plugin, windows, linux, check } = fixture("games");
  const releases = [linux, { ...linux, arch: "arm64" }, windows];
  check(...releases);
  const updated = officialUpdateEntries({ schemaVersion: 1, plugins: [{ ...plugin, verifiedReleases: releases }] },
    [{ ...plugin, verifiedReleases: [windows] }]);
  assert.deepEqual(updated[0].verifiedReleases.filter(r => !r.recognitionOnly), releases);
});

test("sharing cannot change the asset, source, dependencies, host limits or target identity", () => {
  const { windows, linux, check } = fixture("games");
  assert.throws(() => check(linux));
  assert.throws(() => check(windows, linux, { ...linux, hostRange: "0.1.20" }));
  for (const patch of [
    { platform: "any" }, { arch: "any" }, { platform: "win32" }, { recognitionOnly: true },
    { delivery: "local-build" }, { composition: {} }, { dependencies: { other: "1.0.0" } },
    { sha256: "0".repeat(64) }, { inventorySha256: "1".repeat(64) }, { sourceCommit: "2".repeat(40) },
    { assetUrl: windows.assetUrl.replace("win32", "linux") }, { sizeBytes: 1 }, { fileCount: 1 },
    { version: "99.0.0" }, { hostRange: "0.0.1" },
  ]) assert.throws(() => check(windows, { ...linux, ...patch }));
  const bounded = { ...windows, hostRange: ">=0.1.0 <0.2.0" };
  check(bounded, { ...linux, hostRange: "=0.1.19" });
  assert.throws(() => check(bounded, { ...linux, hostRange: ">=0.1.19 <=0.2.0" }));
  assert.throws(() => check(bounded, linux));
});

test("an official package containing native executables cannot be shared across targets", () => {
  const { windows, linux, check } = fixture("computer");
  check(windows);
  assert.throws(() => check(windows, linux), /native file/);
});

test("advertised Linux installs keep compatible parents when another platform ships first", () => {
  const host = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  const entries = officialUpdateEntries(registry);
  for (const arch of ["x64", "arm64"]) {
    const target = (id: string) => entries.find(p => p.id === id)?.verifiedReleases
      .filter(r => !r.recognitionOnly && r.assetUrl && r.platform === "linux" && r.arch === arch && compatibleHostFloor(r.hostRange, host))
      .sort((a, b) => compareVersions(b.version, a.version))[0];
    for (const id of ["autonomy", "surf", "bilibili", "games", "whale-bay-shops"]) {
      const release = target(id);
      assert.ok(release, id + " missing for Linux " + arch);
      for (const [parent, minimum] of Object.entries(release.dependencies)) {
        const dependency = target(parent);
        assert.ok(dependency && compareVersions(dependency.version, minimum) >= 0, id + " needs " + parent + " on " + arch);
      }
    }
  }
});
