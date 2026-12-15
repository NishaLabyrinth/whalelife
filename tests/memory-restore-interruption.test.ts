/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { basename, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Logger } from "../core/logger.ts";
import { Memory } from "../core/memory.ts";
import { MemoryAdmin } from "../core/memory-admin.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const fs = createRequire(import.meta.url)("node:fs/promises") as typeof import("node:fs/promises");
const move = fs.rename;
const logger = { info() {}, warn() {}, error() {} } as unknown as Logger;
const missing = (path: string) => assert.rejects(lstat(path), { code: "ENOENT" });
const current = "刚写入的原文，必须保留\n";

async function fixture(t: TestContext, faults: (step: string, attempt: number) => string | undefined) {
  const root = await temporaryDirectory("whale-restore-restart-");
  const live = join(root, "data", "自定义记忆");
  const memory = new Memory(live, logger);
  await memory.init();
  const sessions = { root, memoryMaintenance: false, locks: new Set<string>() };
  const admin = new MemoryAdmin(memory, sessions, logger);
  const backup = await admin.backup();
  await writeFile(join(live, "facts.md"), current);
  await memory.appendEvent({ session: "alpha", role: "user", text: "before restore" });
  const [episode] = await memory.episodePaths("alpha");
  const original = await readFile(episode);
  const count: Record<string, number> = {};
  let rollback = "", stage = "";
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  t.mock.method(fs, "rename", async (from: string, to: string) => {
    const step = from === live ? "save" : to === live ?
      (basename(from).startsWith(".whalelife-memory-rollback-") ? "rollback" : "install") :
      dirname(to) === admin.backupRoot ? "safety" : "";
    if (step) {
      if (step === "save") rollback = to;
      if (step === "install") stage = from;
      count[step] = (count[step] ?? 0) + 1;
      const code = faults(step, count[step]);
      if (code) throw Object.assign(Error("simulated " + step), { code, syscall: "rename" });
    }
    return move(from, to);
  });
  syncBuiltinESMExports();
  return {
    live, sessions, admin, count, get rollback() { return rollback; }, get stage() { return stage; },
    restore: () => admin.restore({ id: backup.id }),
    restart: () => new Memory(live, logger).init(),
    async intact() {
      assert.equal(await readFile(join(live, "facts.md"), "utf8"), current);
      assert.deepEqual(await readFile(episode), original);
      assert.equal((await admin.backups()).items.filter(x => x.kind === "before-restore").length, 1);
    },
  };
}

test("temporary locks at each memory swap step do not repeat the safety backup", async t => {
  const f = await fixture(t, (step, n) => step !== "safety" && n === 1 ? "EBUSY" : undefined);
  assert.equal((await f.restore()).ok, true);
  assert.deepEqual(f.count, { safety: 1, save: 2, install: 2 });
  assert.equal(await readFile(join(f.live, "facts.md"), "utf8"), "# facts\n");
  await f.restart();
  assert.equal((await f.admin.backups()).items.length, 2);
  assert.deepEqual(await readdir(dirname(f.live)), [basename(f.live)]);
});

test("failed install retries rollback only, preserving the original error and all original bytes", async t => {
  const f = await fixture(t, (step, n) => step === "install" ? "EXDEV" : step === "rollback" && n < 3 ? "EPERM" : undefined);
  await assert.rejects(f.restore(), { code: "EXDEV" });
  assert.deepEqual(f.count, { safety: 1, save: 1, install: 1, rollback: 3 });
  assert.equal(f.sessions.memoryMaintenance, false);
  await f.intact();
  assert.deepEqual(await readdir(dirname(f.live)), [basename(f.live)]);
});

test("an interrupted swap restores the verified original on a later cold start, never a blank memory", async t => {
  let locked = true;
  const f = await fixture(t, step => locked && (step === "install" || step === "rollback") ? "EPERM" : undefined);
  await assert.rejects(f.restore(), /恢复及回滚未完成/);
  assert.deepEqual(f.count, { safety: 1, save: 1, install: 5, rollback: 5 });
  assert.equal(f.sessions.memoryMaintenance, true);
  await missing(f.live);
  await assert.rejects(f.restart(), /停止初始化/);
  await missing(f.live);
  assert.equal(await readFile(join(f.rollback, "facts.md"), "utf8"), current);
  locked = false;
  const sibling = new Memory(join(dirname(f.live), "other"), logger);
  await sibling.init();
  assert.equal(await readFile(join(sibling.root, "facts.md"), "utf8"), "# facts\n");
  await missing(f.live);
  await f.restart();
  await f.intact();
  await missing(f.rollback);
  const attempts = f.count.rollback;
  await f.restart();
  await f.intact();
  assert.equal(f.count.rollback, attempts);
});

for (const changed of ["placeholder", "stage", "original", "index"] as const) {
  test("restart preserves both sides and stops if interrupted restore has a changed " + changed, async t => {
    const f = await fixture(t, step => step === "install" || step === "rollback" ? "EXDEV" : undefined);
    await assert.rejects(f.restore(), /恢复及回滚未完成/);
    let kept = f.rollback;
    if (changed === "placeholder") await mkdir(join(f.live, "uploads"), { recursive: true });
    else if (changed === "index") await writeFile(join(f.rollback, "index.json"), "invalid");
    else {
      const target = changed === "stage" ? f.stage : f.rollback;
      await move(target, target + "-saved");
      if (changed === "original") kept = target + "-saved";
      await mkdir(target);
      await writeFile(join(target, "index.json"), '{"sessions":{}}');
      await writeFile(join(target, "facts.md"), "unrelated");
    }
    await assert.rejects(f.restart(), /停止初始化/);
    await missing(join(f.live, "index.json"));
    assert.equal(await readFile(join(kept, "facts.md"), "utf8"), current);
    assert.equal(f.count.rollback, 1);
  });
}

test("legacy rollback directories fail closed on missing or pre-created memory, but do not replace valid memory", async () => {
  const root = await temporaryDirectory("whale-restore-legacy-");
  const live = join(root, "memory"), rollback = join(root, ".whalelife-memory-rollback-" + randomUUID());
  await mkdir(rollback);
  await writeFile(join(rollback, "facts.md"), current);
  const memory = new Memory(live, logger);
  await assert.rejects(memory.init(), /停止初始化/);
  await missing(live);
  await mkdir(live);
  await assert.rejects(memory.init(), /停止初始化/);
  assert.deepEqual(await readdir(live), []);
  await writeFile(join(live, "index.json"), '{"version":1,"sessions":{}}');
  await writeFile(join(live, "facts.md"), "active");
  await memory.init();
  assert.equal(await readFile(join(live, "facts.md"), "utf8"), "active");
  assert.equal(await readFile(join(rollback, "facts.md"), "utf8"), current);
});
