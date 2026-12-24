/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { reviewedCommunityEntries } from "../../core/community-reviews.ts";
import { compareVersions, parseHostRange } from "../../core/package-host-range.ts";
import { officialUpdateEntries } from "../../core/official-update-registry.ts";
import { inspectCommunityIcon } from "./review-community-icon.mjs";
import { checkRuntimeFile } from "./cache-official.mjs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const context = { window: {}, URL };
runInNewContext(read("../assets/catalog-validation.js"), context);
export const catalog = JSON.parse(read("../catalog.json"));
assert.ok(context.window.isWhaleLifeCatalog(catalog), "Invalid plugin catalog");
for (const entry of catalog.community) {
  if (entry.icon === undefined) continue;
  assert.ok(context.window.whaleLifeCommunityIconURL(entry), entry.id + ": invalid reviewed icon path");
  const bytes = readFileSync(new URL("../" + entry.icon, import.meta.url));
  assert.equal(entry.icon, "assets/community-icons/" + inspectCommunityIcon(bytes).sha256 + ".png", entry.id + ": icon digest mismatch");
}
const reviewedCommunity = reviewedCommunityEntries(catalog);
// The same reviewed archive must have the same data policy on every platform.
export function checkCommunitySettings(entry) {
  const byDigest = new Map();
  for (const release of entry.verifiedReleases ?? []) {
    for (const field of ["mutableJson", "runtimePaths"]) {
      const key = release.sha256 + "/" + field;
      const paths = (release[field] ?? []).toSorted();
      if (byDigest.has(key)) {
        assert.deepEqual(paths, byDigest.get(key),
          entry.id + " v" + release.version + ": 同一发行包的 " + field + " 必须一致");
      }
      byDigest.set(key, paths);
    }
  }
}
const packagedIds = new Set(reviewedCommunity.map(entry => entry.id));
for (const entry of catalog.community) {
  checkCommunitySettings(entry);
  // This listing predates the package requirement and only provides manual instructions.
  if (entry.id === "color-note" && entry.repository === "https://github.com/iinukami/whalelife-community-color-note") continue;
  assert.ok(packagedIds.has(entry.id), entry.id + ": 新收录社区插件至少需要一个已审核发行包");
}
function checkDisplayVersion(card, releases) {
  const versions = releases.filter(release => !release.recognitionOnly).map(release => release.version);
  if (versions.length) assert.equal(card.version, versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0],
    card.id + ": catalog display version differs from the newest reviewed release");
}
for (const entry of reviewedCommunity) {
  checkDisplayVersion(catalog.community.find(card => card.id === entry.id), entry.verifiedReleases);
}
const { official } = catalog;
const manifest = JSON.parse(read("../official-releases.json"));

assert.equal(manifest.schemaVersion, 1);
// Validate with the same rules as a host reading this candidate during a manual update.
officialUpdateEntries(manifest, manifest.plugins);
const ids = Array.from(official, plugin => plugin.id);
assert.equal(new Set(ids).size, ids.length, "Duplicate official plugin id");
assert.deepEqual(manifest.plugins.map(plugin => plugin.id), ids, "Catalog and manifest order differ");

function checkInventory(digest, preserved = [], shared = false, mutableJson = [], runtimePaths = []) {
  assert.match(digest, /^[a-f0-9]{64}$/);
  const raw = readFileSync(new URL("../inventories/" + digest + ".json", import.meta.url));
  assert.equal(createHash("sha256").update(raw).digest("hex"), digest);
  const inventory = JSON.parse(raw);
  assert.equal(inventory.format, 1);
  assert.ok(Array.isArray(inventory.files) && inventory.files.length > 0);
  const paths = new Set();
  for (const { path, size, sha256 } of inventory.files) {
    assert.ok(typeof path === "string" && path.length <= 4096 && path.normalize("NFC") === path &&
      !/[\\<>:"|?*\x00-\x1f]/u.test(path) && path.split("/").every(part => part && !/[. ]$/.test(part) &&
        !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part) && !/~\d+(?:\.|$)/.test(part)));
    if (shared) assert.ok(!/\.(?:node|dll|exe|dylib|so(?:\.\d+)*)$/i.test(path),
      "Shared official asset contains a native file: " + path);
    const lower = path.toLowerCase();
    assert.ok(!paths.has(lower), "Duplicate inventory path");
    checkRuntimeFile(path, runtimePaths);
    assert.ok(!/^(?:sub\/[^/]+\/)*(?:data|config|config\.(?:json|ya?ml)|settings\.json|\.env(?:\.[^/]*)?)(?:\/|$)/.test(lower) &&
      !preserved.some(p => lower === p.toLowerCase() || lower.startsWith(p.toLowerCase() + "/")), "Persistent file in inventory");
    paths.add(lower);
    assert.ok(Number.isSafeInteger(size) && size >= 0);
    assert.match(sha256, /^[a-f0-9]{64}$/);
  }
  assert.ok(inventory.files.some(file => file.path === "plugin.yaml"), "Missing plugin.yaml");
  for (const path of mutableJson) {
    assert.ok(inventory.files.some(file => file.path === path), "mutableJson 未命中发行包清单中的文件: " + path);
  }
  return { sizeBytes: raw.length, fileCount: inventory.files.length };
}

// An exception to digest uniqueness requires a separately reviewed, explicit
// target for the identical direct asset. The original URL is checked for every row.
function sharedAsset(plugin, group) {
  assert.ok(group.every(r => r.delivery === "github-release" && !r.recognitionOnly && !r.composition),
    plugin.id + ": duplicate official asset");
  const source = group.find(r => r.assetUrl === plugin.repository + "/releases/download/v" + r.version + "/" +
    [plugin.id, r.version, r.platform, r.arch].join("-") + ".wlpkg.gz");
  assert.ok(source, plugin.id + ": no original review for shared asset");
  const targets = new Set();
  const original = parseHostRange(source.hostRange);
  for (const release of group) {
    const { platform, arch, verification, hostRange } = release;
    const target = platform + "/" + arch;
    assert.ok(platform !== "any" && arch !== "any" && !targets.has(target),
      plugin.id + ": expected distinct, explicit platforms for a shared asset");
    targets.add(target);
    assert.deepEqual(release, { ...source, platform, arch, verification, hostRange },
      plugin.id + ": inconsistent metadata for the same official asset");
    const range = parseHostRange(hostRange);
    assert.ok(original && range && compareVersions(range.minimum, original.minimum) >= 0 &&
      (!original.maximum || (range.maximum && (compareVersions(range.maximum, original.maximum) < 0 ||
        (range.maximum === original.maximum && (!range.inclusive || original.inclusive))))),
      plugin.id + ": shared asset exceeds its original host range");
  }
  return source;
}

for (const [index, plugin] of manifest.plugins.entries()) checkOfficialPlugin(plugin, official[index]);

export function checkOfficialPlugin(plugin, card) {
  assert.ok(!Object.hasOwn(card, "mutableJson"), plugin.id + ": mutableJson 请按发行包登记");
  assert.ok(!Object.hasOwn(card, "runtimePaths") && !Object.hasOwn(plugin, "runtimePaths"),
    plugin.id + ": runtimePaths 请按发行包登记");
  assert.ok(!Object.hasOwn(plugin, "parentCompatibility") && !Object.hasOwn(card, "parentCompatibility"),
    plugin.id + ": parentCompatibility 须登记在社区子插件的发行记录中");
  assert.equal(plugin.name, card.name);
  assert.equal(plugin.repository, card.repository);
  assert.deepEqual(plugin.requiredPlugins, Array.from(card.dependencies));
  const repo = new URL(plugin.repository);
  assert.ok(plugin.requiredPlugins.every(id => ids.includes(id) && id !== plugin.id));
  assert.ok(plugin.parentId === null || plugin.requiredPlugins.includes(plugin.parentId));
  const preserved = plugin.preserve ?? [];
  assert.ok(Array.isArray(preserved) && new Set(preserved).size === preserved.length);
  for (const path of preserved) {
    assert.ok(typeof path === "string" && !/[\\:\x00-\x1f]/u.test(path) &&
      path.split("/").every(part => part && part !== "." && part !== ".."));
  }
  assert.ok(Array.isArray(plugin.verifiedReleases));
  checkDisplayVersion(card, plugin.verifiedReleases);
  const hashes = new Set();
  const shared = new Map();
  for (const [hash, group] of Map.groupBy(plugin.verifiedReleases, r => r.sha256)) {
    if (group.length > 1) shared.set(hash, sharedAsset(plugin, group));
  }
  for (const release of plugin.verifiedReleases) {
    assert.ok(!Object.hasOwn(release, "parentCompatibility"), plugin.id + ": parentCompatibility 仅用于社区子插件的发行记录");
    for (const key of ["version", "hostRange", "platform", "arch", "verification"]) {
      assert.ok(typeof release[key] === "string" && release[key].trim(), plugin.id + ": missing " + key);
    }
    assert.match(release.sourceCommit, /^[a-f0-9]{40}$/);
    assert.ok(parseHostRange(release.hostRange), plugin.id + ": invalid hostRange");
    assert.match(release.sha256, /^[a-f0-9]{64}$/);
    const sharedSource = shared.get(release.sha256);
    assert.ok(!hashes.has(release.sha256) || sharedSource, "Duplicate official asset");
    hashes.add(release.sha256);
    assert.ok(Number.isSafeInteger(release.fileCount) && release.fileCount > 0);
    assert.ok(Number.isSafeInteger(release.sizeBytes) && release.sizeBytes > 0);
    if (release.recognitionOnly === true) {
      assert.equal(release.delivery, "inventory");
      assert.equal(release.inventoryPath, "market/inventories/" + release.sha256 + ".json");
      assert.deepEqual(checkInventory(release.sha256, preserved, false, release.mutableJson, release.runtimePaths),
        { sizeBytes: release.sizeBytes, fileCount: release.fileCount });
    } else if (release.delivery === "github-release") {
      const inventoryInfo = checkInventory(release.inventorySha256, preserved, !!sharedSource, release.mutableJson, release.runtimePaths);
      assert.equal(inventoryInfo.fileCount, release.fileCount);
      const asset = sharedSource ?? release;
      const base = repo.href + "/releases/download/v" + release.version + "/" +
        [plugin.id, release.version, asset.platform, asset.arch].join("-");
      if (release.composition) {
        const { packagePart, zipPart, name, version } = release.composition;
        assert.ok(name?.trim() && version?.trim());
        assert.equal(release.assetUrl, undefined);
        assert.equal(packagePart.repository, plugin.repository);
        assert.equal(packagePart.assetUrl, base + "-plugin-only.wlpkg.gz");
        for (const part of [packagePart, zipPart]) {
          assert.match(part.sha256, /^[a-f0-9]{64}$/);
          assert.ok(Number.isSafeInteger(part.sizeBytes) && part.sizeBytes > 0);
        }
        assert.match(zipPart.repository, /^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/);
        const prefix = zipPart.repository + "/releases/download/";
        assert.ok(zipPart.assetUrl.startsWith(prefix) && /^[\w.-]+\/[\w.-]+\.zip$/.test(zipPart.assetUrl.slice(prefix.length)));
        const inventory = JSON.parse(read("../inventories/" + release.inventorySha256 + ".json"));
        const files = new Set(inventory.files.map(file => file.path));
        assert.ok(Array.isArray(zipPart.files) && zipPart.files.length > 0);
        const members = new Set();
        for (const { path, member } of zipPart.files) {
          assert.ok(files.delete(path), "Missing or duplicate component file");
          assert.ok(typeof member === "string" && member.split("/").every(part => /^[A-Za-z0-9_-][\w.-]*$/.test(part)));
          assert.ok(!members.has(member), "Duplicate upstream ZIP member");
          members.add(member);
        }
      } else {
        assert.equal(release.assetUrl, base + ".wlpkg.gz");
      }
    } else {
      assert.equal(release.delivery, "local-build");
      assert.ok(!release.assetUrl && !release.composition);
    }
    assert.ok(release.dependencies && typeof release.dependencies === "object" && !Array.isArray(release.dependencies));
    for (const [dep, range] of Object.entries(release.dependencies)) {
      assert.ok(ids.includes(dep) && dep !== plugin.id && typeof range === "string" && range.trim());
      if (dep === plugin.parentId)
        assert.match(range, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, plugin.id + ": expected a minimum stable parent version");
    }
    assert.deepEqual(Object.keys(release.dependencies).sort(), [...plugin.requiredPlugins].sort());
  }
}
const managedIds = new Set(manifest.plugins.map(p => p.parentId ? p.parentId + "/" + p.id : p.id));
const builds = new Set();
assert.ok(Array.isArray(manifest.installedBuilds ?? []));
for (const build of manifest.installedBuilds ?? []) {
  assert.match(build.runtimeId, /^[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)*$/);
  assert.ok(!managedIds.has(build.runtimeId), "Installed build duplicates a managed plugin");
  for (const field of ["version", "platform", "arch"]) {
    assert.ok(typeof build[field] === "string" && build[field].length && build[field] === build[field].trim());
  }
  assert.match(build.sourceCommit, /^[a-f0-9]{40}$/);
  checkInventory(build.sha256);
  const key = JSON.stringify([build.runtimeId, build.version, build.platform, build.arch, build.sha256]);
  assert.ok(!builds.has(key), "Duplicate installed build");
  builds.add(key);
}
console.log("Official entries checked:", ids.join(", "));
