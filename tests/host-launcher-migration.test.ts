/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { launcherBundleDigest, migrateSlottedBackup, migrateSlottedLauncher, readLauncherBundle } from "../core/host-launcher-migration.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

test("the pinned launcher matches its release sources and a complete Windows checkout", async () => {
  const files = await readLauncherBundle(fileURLToPath(new URL("../core/", import.meta.url)));
  const root = await temporaryDirectory("whale-launcher-bundle-");
  for (const [name, bytes] of files)
    await writeFile(join(root, name), bytes.toString("utf8").replaceAll("\n", "\r\n"));
  assert.deepEqual(await readLauncherBundle(root), files);
  await writeFile(join(root, "host-child.ts"), "// different build\n", {flag:"a"});
  await assert.rejects(readLauncherBundle(root), /与已验证清单不符/);
});

test("the slotted migration leaves an unrecognized installed backup module intact", async () => {
  const root = await temporaryDirectory("whale-launcher-local-backup-"), core = join(root, "core");
  await mkdir(core);
  const path = join(core, "host-update-backup.ts"), original = Buffer.from("// locally maintained backup helper\n");
  await writeFile(path, original);
  await migrateSlottedBackup(root, core);
  assert.deepEqual(await readFile(path), original);
  assert.deepEqual(await readdir(root), ["core"]);
});

test("slotted migration does not redirect a locally maintained start entry or worker", async () => {
  const root = await temporaryDirectory("whale-launcher-custom-"), core = join(root, "core");
  await mkdir(core);
  const entry = join(core, "index.ts");
  const source = await readFile(new URL("../core/index.ts", import.meta.url));
  const local = Buffer.concat([source, Buffer.from("\n// local console\n")]);
  await writeFile(entry, local);
  assert.equal(await migrateSlottedLauncher(root, core), false);
  assert.deepEqual(await readFile(entry), local);

  const files = await readLauncherBundle(fileURLToPath(new URL("../core/", import.meta.url)));
  for (const [name, bytes] of files) await writeFile(join(core, name), bytes);
  await writeFile(entry, source);
  const worker = join(core, "host-child.ts");
  await writeFile(worker, "// local worker\n", {flag:"a"});
  const customized = await readFile(worker);
  assert.equal(await migrateSlottedLauncher(root, core), false);
  assert.deepEqual(await readFile(entry), source);
  assert.deepEqual(await readFile(worker), customized);
  assert.deepEqual(await readdir(root), ["core"]);
});

test("a redirected entry requires the exact saved original before any launcher is replaced", async () => {
  const root = await temporaryDirectory("whale-launcher-original-"), core = join(root, "core");
  const saved = join(root, ".whalelife-updates", "launchers", launcherBundleDigest);
  await mkdir(core);
  await mkdir(saved, {recursive:true});
  const index = join(core, "index.ts");
  const original = 'await import("./host-supervisor.ts");\n';
  const custom = 'await import("../.whalelife-updates/launchers/' + launcherBundleDigest + '/host-supervisor.ts");\n// custom\n';
  await writeFile(join(saved, "index.ts.original"), original);
  await writeFile(index, custom);
  assert.equal(await migrateSlottedLauncher(root, core), false);
  assert.equal(await readFile(index,"utf8"), custom);
  assert.deepEqual(await readdir(saved), ["index.ts.original"]);
});
