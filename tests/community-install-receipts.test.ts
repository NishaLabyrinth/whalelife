/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readPackageInstalls, receiptHasProgram, recordPackageInstalls, removePackageInstall } from "../core/community-install-receipts.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

test("官方与社区安装记录保存配置路径，旧回执保持缺省且无效路径不能覆盖原记录", async () => {
  const root = await temporaryDirectory("whale-mutable-receipts-");
  const legacy = {id:"legacy", name:"旧插件", version:"1.0.0", sha256:"a".repeat(64), dependencies:[]};
  const community = {...legacy, id:"demo", mutableJson:["gm-settings.json"]};
  const official = {...legacy, id:"sample", repository:"https://github.com/example/sample", platform:"win32", arch:"x64",
    preserve:[], bundledPluginIds:[], mutableJson:["game-settings.json"]};
  await recordPackageInstalls(root, [legacy, community], [official]);
  const receipts = await readPackageInstalls(root);
  assert.deepEqual(receipts.community.get(legacy.id), legacy);
  assert.deepEqual(receipts.community.get(community.id), community);
  assert.deepEqual(receipts.official.get(official.id), official);
  const file = join(root, "config/community-installs.json");
  const original = await readFile(file, "utf8");
  const badCommunity = {...community, mutableJson:["../file.json"]};
  const badOfficial = {...official, mutableJson:["package.json"]};
  await assert.rejects(recordPackageInstalls(root, [badCommunity]), /mutableJson/);
  await assert.rejects(recordPackageInstalls(root, [], [badOfficial]), /mutableJson/);
  assert.equal(await readFile(file, "utf8"), original);
  for (const content of [{installs:[badCommunity]}, {installs:[], officialInstalls:[badOfficial]}]) {
    await writeFile(file, JSON.stringify({format:1, ...content}));
    await assert.rejects(readPackageInstalls(root), /mutableJson/);
  }
});

test("卸载原子替换安装回执和最小保留记录，同源重装后仅删除对应保留项", async () => {
  const root = await temporaryDirectory("whale-runtime-retained-");
  const community = {id:"notes", repository:"https://github.com/example/notes", name:"记事", version:"1.0.0",
    sha256:"a".repeat(64), dependencies:[], runtimePaths:["desktop/logs", "shots"]};
  const official = {...community, id:"sample", repository:"https://github.com/example/sample", platform:process.platform,
    arch:process.arch, preserve:[], bundledPluginIds:[]};
  const kept = {id:community.id, repository:community.repository, community:true, platform:process.platform,
    arch:process.arch, runtimePaths:["shots"]};
  const other = {...kept, id:official.id, repository:official.repository, community:false};
  const file = join(root, "config/community-installs.json");
  await recordPackageInstalls(root, [community], [official]);
  const original = await readFile(file, "utf8");
  const remove = (retained: typeof kept) => removePackageInstall(root, community.id, community, true,
    new Set([community.id]), new Map(), retained);
  for (const invalid of [{...kept, repository:official.repository}, {...kept, community:false}, {...kept, id:"other"},
    {...kept, runtimePaths:["../shots"]}, {...kept, runtimePaths:[]}]) {
    await assert.rejects(remove(invalid));
    assert.equal(await readFile(file, "utf8"), original);
  }
  await remove({...community, ...kept});
  const after = await readPackageInstalls(root);
  assert.equal(after.community.size, 0);
  assert.deepEqual(after.official.get(official.id), official);
  assert.deepEqual(after.retained?.get(community.id), kept);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).retainedRuntime, [kept]);
  await removePackageInstall(root, official.id, official, false, new Set([official.id]), new Map(), other);
  assert.deepEqual((await readPackageInstalls(root)).retained, new Map([[kept.id, kept], [other.id, other]]));
  await assert.rejects(recordPackageInstalls(root, [{...community, runtimePaths:["index.ts"]}]));
  assert.equal((await readPackageInstalls(root)).retained?.size, 2);
  await recordPackageInstalls(root, [community]);
  assert.deepEqual((await readPackageInstalls(root)).retained, new Map([[other.id, other]]));
  await recordPackageInstalls(root, [], [official]);
  assert.equal((await readPackageInstalls(root)).retained, undefined);
  assert.equal(await readFile(file, "utf8"), original);
  for (const retainedRuntime of [null, {}, [null], [kept, kept], [{...kept, runtimePaths:["../shots"]}],
    [{...kept, platform:"any"}], [{...kept, repository:"file:///local"}]]) {
    await writeFile(file, JSON.stringify({format:1, installs:[], retainedRuntime}));
    await assert.rejects(readPackageInstalls(root));
  }
  await writeFile(file, JSON.stringify({format:1, installs:[community], retainedRuntime:[kept]}));
  await assert.rejects(readPackageInstalls(root), /冲突/);
});

test("只有每份回执逐项登记的运行资料可留在已卸载目录，其他文件和链接仍算占用", async () => {
  const root = await temporaryDirectory("whale-runtime-receipts-");
  const runtimePaths = ["desktop/.user-data", "desktop/logs", "desktop/window.json", "shots"];
  const community = {id:"notes", name:"记事", version:"1.0.0", sha256:"a".repeat(64), dependencies:[], runtimePaths};
  const official = {...community, id:"sample", repository:"https://github.com/example/sample", platform:"win32", arch:"x64",
    preserve:["legacy"], bundledPluginIds:[]};
  await recordPackageInstalls(root, [community], [official]);
  const receipts = await readPackageInstalls(root);
  assert.deepEqual(receipts.community.get(community.id), community);
  assert.deepEqual(receipts.official.get(official.id), official);
  for (const receipt of [community, official]) {
    const dir = join(root, "plugins", receipt.id);
    for (const path of ["desktop/.user-data/session", "desktop/logs", "shots", "data", ...(receipt === official ? ["legacy"] : [])]) {
      await mkdir(join(dir, path), {recursive:true});
      await writeFile(join(dir, path, "keep"), "value");
    }
    await writeFile(join(dir, "desktop/window.json"), "{}");
    assert.equal(await receiptHasProgram(root, receipt), false);
    assert.equal(await receiptHasProgram(root, {...receipt, runtimePaths:undefined}), true);
    const sibling = join(dir, "desktop/logs-old.txt");
    await writeFile(sibling, "unreviewed");
    assert.equal(await receiptHasProgram(root, receipt), true);
    await unlink(sibling);
    await link(join(dir, "desktop/window.json"), join(dir, "shots/link"));
    assert.equal(await receiptHasProgram(root, receipt), true);
  }
  const file = join(root, "config/community-installs.json"), original = await readFile(file, "utf8");
  const broken = {...community, runtimePaths:["../shots"]};
  await assert.rejects(recordPackageInstalls(root, [broken]), /runtimePaths/);
  await assert.rejects(recordPackageInstalls(root, [], [{...official, runtimePaths:["index.ts"]}]), /runtimePaths/);
  assert.equal(await readFile(file, "utf8"), original);
  await writeFile(file, JSON.stringify({format:1, installs:[broken]}));
  await assert.rejects(readPackageInstalls(root), /runtimePaths/);
});
