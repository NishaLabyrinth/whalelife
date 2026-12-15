/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { Memory } from "../core/memory.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const { readdir, lstat } = fs;
const tempName = "session.json.8c44511a-f953-4a89-acf6-40e8c78552ab.tmp";

async function fixture(t: TestContext) {
  const root = await temporaryDirectory("whale-memory-status-");
  const memory = new Memory(root, { info() {} } as any);
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  await memory.init();
  const dir = memory.sessionDir("one");
  await fs.mkdir(dir);
  return { root, memory, dir };
}

test("status survives an atomic rename after listing and counts each session once", async t => {
  const { root, memory, dir } = await fixture(t);
  const file = join(dir, "session.json");
  const temp = join(dir, tempName);
  await fs.writeFile(file, "{}");
  await fs.writeFile(temp, '{"v":2}');
  await fs.writeFile(join(root, "sessions", "one.jsonl"), "123");
  await fs.writeFile(join(root, "sessions", "two.jsonl"), "4567");
  await fs.mkdir(join(dir, "episodes"));
  await fs.writeFile(join(dir, "episodes", "log.jsonl"), "12");
  let renamed = false;
  t.mock.method(fs, "readdir", async (path: string, options: any) => {
    const entries = await readdir(path, options);
    if (path === dir && !renamed) {
      await fs.rename(temp, file);
      renamed = true;
    }
    return entries;
  });
  syncBuiltinESMExports();
  const status = await memory.status();
  assert.equal(renamed, true);
  assert.equal(status.files, 2);
  assert.equal(status.bytes, 7 + 3 + 4 + 2);
  assert.equal(await fs.readFile(file, "utf8"), '{"v":2}');
});

test("staged writes do not inflate usage or create phantom sessions, ordinary .tmp files still count", async t => {
  const { memory, dir } = await fixture(t);
  const temp = join(dir, tempName);
  await fs.writeFile(temp, "pending");
  const pending = await memory.status();
  assert.equal(pending.files, 0);
  assert.equal(pending.bytes, 0);
  await fs.writeFile(join(dir, "session.json"), "saved");
  await fs.writeFile(join(dir, "other.tmp"), "data");
  const status = await memory.status();
  assert.equal(status.files, 1);
  assert.equal(status.bytes, 9);
  assert.equal(await fs.readFile(temp, "utf8"), "pending");
});

test("status uses the checked size without a second stat and skips a vanished subdirectory", async t => {
  const { memory, dir, root } = await fixture(t);
  const gone = join(dir, "gone"), file = join(dir, "session.json");
  await fs.mkdir(gone);
  await fs.writeFile(file, "{}");
  let moved = false;
  t.mock.method(fs, "lstat", async (path: string) => {
    const info = await lstat(path);
    if (path === gone || path === file) {
      await fs.rename(path, join(root, path === gone ? "moved-dir" : "moved-file"));
      if (path === gone) moved = true;
    }
    return info;
  });
  syncBuiltinESMExports();
  const status = await memory.status();
  assert.equal(moved, true);
  assert.equal(status.files, 1);
  assert.equal(status.bytes, 2);
  assert.equal((await memory.status()).files, 0);
});

test("status propagates missing roots, access and I/O errors, and rejects linked files", async t => {
  const { memory, dir, root } = await fixture(t);
  const file = join(dir, "session.json");
  await fs.writeFile(file, "{}");
  const missing = new Memory(join(root, "missing"), memory.logger);
  await assert.rejects(missing.status(), { code: "ENOENT" });
  let code = "EACCES";
  t.mock.method(fs, "lstat", async (path: string) => {
    if (path === file && code) throw Object.assign(Error(code), { code });
    return lstat(path);
  });
  syncBuiltinESMExports();
  await assert.rejects(memory.status(), { code: "EACCES" });
  code = "EIO";
  await assert.rejects(memory.status(), { code: "EIO" });
  code = "";
  await fs.link(file, join(root, "second-link"));
  await assert.rejects(memory.status(), /链接或特殊文件/);
  await fs.rename(file, join(dir, tempName));
  await assert.rejects(memory.status(), /链接或特殊文件/);
});

test("only live statistics may skip a missing entry, migration must stop", async t => {
  const { root, memory } = await fixture(t);
  const file = join(root, "sessions", "legacy.jsonl");
  await fs.writeFile(file, "{}\n");
  const error = Object.assign(Error("missing during scan"), { code: "ENOENT" });
  t.mock.method(fs, "lstat", async (path: string) => {
    if (path === file) throw error;
    return lstat(path);
  });
  syncBuiltinESMExports();
  assert.equal((await memory.status()).files, 0);
  await assert.rejects(memory.migrate(), failure => failure === error);
  assert.equal(await fs.readFile(file, "utf8"), "{}\n");
});
