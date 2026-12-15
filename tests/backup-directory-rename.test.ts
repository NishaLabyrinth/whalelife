/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { basename, dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { prepareHostBackup } from "../core/host-update-backup.ts";
import type { Logger } from "../core/logger.ts";
import { Memory } from "../core/memory.ts";
import { MemoryAdmin } from "../core/memory-admin.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const fs = createRequire(import.meta.url)("node:fs/promises") as typeof import("node:fs/promises");
const { rename: move, writeFile: write } = fs;
const config = JSON.stringify({ memory: { root: "memory" }, personas: {} });
const facts = Buffer.from("仅用于隔离备份测试的内容。\n");
const failure = (code: string) => Object.assign(Error("backup rename: " + code), { code, syscall: "rename" });

async function fixture(t: TestContext, kind: "host" | "memory") {
  const root = await temporaryDirectory("whale-backup-rename-");
  await mkdir(join(root, "config"));
  await writeFile(join(root, "config/config.json"), config);
  await mkdir(join(root, "memory"));
  await writeFile(join(root, "memory/facts.txt"), facts);
  const completed: unknown[] = [];
  const logger = {
    info(message: string, details: unknown) { if (message === "记忆备份完成") completed.push(details); },
    warn() {}, error() {},
  } as unknown as Logger;
  const admin = new MemoryAdmin(new Memory(join(root, "memory"), logger), { root, locks: new Set() }, logger);
  const slot = "backup-" + randomUUID();
  const parent = kind === "host" ? join(root, ".whalelife-updates") : admin.backupRoot;
  const manifest = kind === "host" ? "items.json" : "manifest.json";
  const state = { source: "", target: "", attempts: 0, manifests: 0 };
  const run = () => kind === "host" ? prepareHostBackup(root, slot) : admin.backup();

  // Only intercept publication of the finished snapshot. All copying, hashing and
  // manifest generation use the production path and real project-local files.
  function intercept(before: (attempt: number) => Promise<void>) {
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    t.mock.method(fs, "writeFile", (...args: Parameters<typeof write>) => {
      if (typeof args[0] === "string" && basename(args[0]) === manifest) state.manifests++;
      return write(...args);
    });
    t.mock.method(fs, "rename", async (from: string, to: string) => {
      if (dirname(to) !== parent) return move(from, to);
      state.attempts++;
      if (state.attempts === 1) { state.source = from; state.target = to; }
      assert.equal(dirname(from), parent);
      assert.match(basename(from), kind === "host" ? /^\.backup-slot-preparing-/ : /^\.pending-/);
      if (kind === "host") assert.equal(basename(to), slot);
      assert.equal(from, state.source);
      assert.equal(to, state.target);
      assert.equal(state.manifests, 1);
      assert.equal(completed.length, 0);
      await before(state.attempts);
      await move(from, to);
    });
    syncBuiltinESMExports();
  }
  async function originals() {
    assert.equal(await readFile(join(root, "config/config.json"), "utf8"), config);
    assert.deepEqual(await readFile(join(root, "memory/facts.txt")), facts);
    assert.equal(state.manifests, 1);
  }
  async function verified(folder: string) {
    const saved = JSON.parse(await readFile(join(folder, manifest), "utf8"));
    if (kind === "host") {
      assert.equal(await readFile(join(folder, "owner"), "utf8"), "whalelife.host-backup/1");
      const paths = saved.map((item: { path: string }) => item.path);
      assert.deepEqual(saved.filter((item: { present: boolean }) => item.present)
        .map((item: { path: string }) => item.path).sort(), ["config", "memory"]);
      assert.equal(await readFile(join(folder, "saved", String(paths.indexOf("config")), "config.json"), "utf8"), config);
      assert.deepEqual(await readFile(join(folder, "saved", String(paths.indexOf("memory")), "facts.txt")), facts);
    } else {
      assert.equal(saved.id, basename(state.target));
      assert.equal(saved.kind, "manual");
      assert.equal(saved.bytes, facts.length);
      assert.deepEqual(saved.files, [{ path: "facts.txt", bytes: facts.length, sha256: createHash("sha256").update(facts).digest("hex") }]);
      assert.deepEqual(await readFile(join(folder, "data/facts.txt")), facts);
    }
  }
  return { state, parent, admin, completed, intercept, run, originals, verified };
}

for (const kind of ["host", "memory"] as const) {
  test(`${kind} backup publishes the same snapshot once after EPERM, EACCES and EBUSY`, async t => {
    const f = await fixture(t, kind);
    const codes = ["EPERM", "EACCES", "EBUSY"];
    f.intercept(async attempt => { if (attempt <= codes.length) throw failure(codes[attempt - 1]); });
    const result = await f.run();
    assert.equal(f.state.attempts, 4);
    await f.originals();
    await f.verified(f.state.target);
    assert.deepEqual(await readdir(f.parent), [basename(f.state.target)]);
    if (kind === "memory") {
      const id = basename(f.state.target);
      assert.ok(result && result.valid && result.id === id);
      assert.deepEqual((await f.admin.backups()).items, [result]);
      assert.deepEqual(f.completed, [{ id, files: 1, bytes: facts.length, kind: "manual" }]);
    }
  });

  for (const [code, attempts] of [["EPERM", 5], ["EXDEV", 1]] as const) {
    test(`${kind} backup stops after ${attempts} rename attempt(s) on ${code} without publishing`, async t => {
      const f = await fixture(t, kind);
      f.intercept(async () => { throw failure(code); });
      await assert.rejects(f.run(), { code });
      assert.equal(f.state.attempts, attempts);
      await f.originals();
      assert.deepEqual(f.completed, []);
      await assert.rejects(fs.lstat(f.state.target), { code: "ENOENT" });
      if (kind === "memory") assert.deepEqual((await f.admin.backups()).items, []);
    });
  }

  for (const changed of ["target", "source"] as const) {
    test(`${kind} backup refuses to retry after another directory takes the ${changed} path`, async t => {
      const f = await fixture(t, kind);
      const saved = join(f.parent, "displaced");
      f.intercept(async attempt => {
        if (attempt !== 1) assert.fail("must check both paths before another rename");
        if (changed === "source") await move(f.state.source, saved);
        const other = f.state[changed];
        await mkdir(other);
        await write(join(other, "foreign.txt"), "unrelated");
        throw failure("EPERM");
      });
      await assert.rejects(f.run());
      assert.equal(f.state.attempts, 1);
      await f.originals();
      assert.deepEqual(f.completed, []);
      const other = f.state[changed];
      assert.deepEqual(await readdir(other), ["foreign.txt"]);
      assert.equal(await readFile(join(other, "foreign.txt"), "utf8"), "unrelated");
      if (changed === "source") {
        await f.verified(saved);
        await assert.rejects(fs.lstat(f.state.target), { code: "ENOENT" });
      }
      if (kind === "memory") assert.equal((await f.admin.backups()).items.some(item => item.valid), false);
    });
  }
}
