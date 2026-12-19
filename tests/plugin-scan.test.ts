/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";
import { Logger } from "../core/logger.ts";
import { Runtime } from "../core/runtime.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

async function fixture(t: TestContext) {
  const root = await temporaryDirectory("whale-plugin-scan-");
  const plugins = join(root, "plugins");
  const runtime = new Runtime(root, new Logger(join(root, "logs")));
  t.after(() => runtime.bus.stop());
  await runtime.bus.start();
  async function plugin(relative: string, id = basename(relative)) {
    const dir = join(plugins, relative);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(join(dir, "plugin.yaml"), JSON.stringify({ id, name: id, version: "1.0.0", description: "fixture" }));
    await fs.writeFile(join(dir, "index.ts"), "export function apply() {}");
  }
  return { runtime, plugins, plugin };
}

test("a bad plugin directory cannot prevent the next plugin or its children from starting", async t => {
  const { runtime, plugins, plugin } = await fixture(t);
  await plugin("bad.backup");
  await plugin("broken", "wrong");
  await fs.mkdir(join(plugins, "data.only", "data"), { recursive: true });
  await plugin("parent");
  await plugin("parent/sub/bad.backup");
  await plugin("parent/sub/healthy");

  await runtime.scan();
  assert.equal(runtime.records.get("parent")?.status, "active");
  assert.equal(runtime.records.get("parent/healthy")?.status, "active");
  assert.equal(runtime.records.get("broken")?.status, "failed");
  assert.match(runtime.records.get("broken").error, /manifest ID 必须匹配目录/);
  for (const id of ["bad.backup", "parent/bad.backup"]) {
    assert.equal(runtime.records.has(id), false);
    assert.ok(runtime.logger.lines.some(line => line.includes(JSON.stringify(id)) && line.includes("插件 ID 无效")));
  }
  assert.equal(runtime.records.has("data.only"), false);
  assert.ok(!runtime.logger.lines.some(line => line.includes("data.only")));
  await assert.rejects(runtime.loadPath("bad.backup"), /插件 ID 无效/);
  await assert.rejects(runtime.checkInstalledPlugins(["broken"]), /预检失败/);
});

test("scan isolates a directory read error but still reports root errors and shutdown", async t => {
  const { runtime, plugins, plugin } = await fixture(t);
  await plugin("unreadable");
  await plugin("working");
  const { readdir } = fs;
  let denied = plugins;
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  t.mock.method(fs, "readdir", async (path: string, options: any) => {
    if (path === denied) throw Error("EACCES");
    return readdir(path, options);
  });
  syncBuiltinESMExports();
  await assert.rejects(runtime.scan(), /EACCES/);
  denied = join(plugins, "unreadable");
  await runtime.scan();
  assert.ok(runtime.logger.lines.some(line => line.includes("unreadable") && line.includes("EACCES")));
  assert.equal(runtime.records.get("working")?.status, "active");
  denied = "";
  runtime.beginClose();
  await assert.rejects(runtime.scan(), /核心正在关闭/);
});

test("a failed child discovery during package commit still fails the parent load", async t => {
  const { runtime, plugin } = await fixture(t);
  await plugin("parent");
  await plugin("parent/sub/bad.backup");
  const finish = runtime.beginPackageCommit();
  try {
    const record = await runtime.loadPath("parent");
    assert.equal(record.status, "failed");
    assert.match(record.error, /插件 ID 无效/);
  } finally {
    finish();
  }
});
