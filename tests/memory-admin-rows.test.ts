/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { appendFile, link, mkdir, rename, stat, truncate, unlink, writeFile } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { Memory } from "../core/memory.ts";
import { MemoryAdmin, MemoryAdminError } from "../core/memory-admin.ts";
import { withArchiveFile } from "../core/memory-admin-rows.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const MiB = 1024 * 1024;
async function fixture() {
  const root = await temporaryDirectory("whale-admin-rows-");
  const logger: any = { info() {}, warn() {}, error() {} };
  const memory = new Memory(join(root, "memory"), logger);
  await memory.init();
  await memory.saveSessionMeta("s", { name: "archive" });
  const dir = join(memory.sessionDir("s"), "episodes");
  await mkdir(dir, { recursive: true });
  const admin = new MemoryAdmin(memory, { root, locks: new Set() }, logger);
  return { admin, dir, memory };
}

// 32 MiB of JSONL, written in 1 MiB chunks. Keep the identifying field short for the assertions.
async function month(path: string, label: string) {
  const row = { type: "message", text: label, persona_id: label, body: "" };
  row.body = "x".repeat(32767 - JSON.stringify(row).length);
  const block = (JSON.stringify(row) + "\n").repeat(32);
  for (let i = 0; i < 32; i++) await appendFile(path, block);
}

test("archive pages cross the old 64 MiB aggregate and individual limits, seek and search in file order", async () => {
  const { dir, admin, memory } = await fixture();
  const legacy = join(dir, "legacy.jsonl"), current = join(dir, "2026-11.jsonl");
  await month(legacy, "legacy");
  await month(current, "first");
  const before = await admin.session("s", 1023, 2);
  assert.equal(before.bytes, 64 * MiB);
  assert.deepEqual(before.items.map(row => row.text), ["legacy", "first"]);
  await appendFile(current, "\n");
  const after = await admin.session("s", 1023, 2);
  assert.equal(after.bytes, 64 * MiB + 1);
  assert.equal(after.total, 2048);
  assert.deepEqual(after.items, before.items);
  await month(current, "second");
  assert.equal((await stat(current)).size, 64 * MiB + 1);
  await writeFile(join(dir, "2026-12.jsonl"), '{"type":"tool","text":"Second"}');
  const page = await admin.session("s", 2047, 2);
  assert.equal(page.total, 3073);
  assert.deepEqual(page.items.map(row => row.text), ["first", "second"]);
  const results = await admin.session("s", 1023, 2, "SeCoNd");
  assert.equal(results.total, 1025);
  assert.deepEqual(results.items.map(row => row.text), ["second", "Second"]);
  const catalog = await admin.catalog({ search: "LEGACY" });
  assert.equal(catalog.sessions.total, 1);
  assert.deepEqual(catalog.sessions.items[0].last_persona, { id: "second", name: "second" });
  assert.equal((await admin.catalog({ search: "missing" })).sessions.total, 0);

  // The count and sparse positions are known now. No whole-file read for a late page.
  const fs = createRequire(import.meta.url)("node:fs/promises"), original = fs.open;
  const positions: number[] = [];
  fs.open = async (path: string, ...args: any[]) => {
    const file = await original(path, ...args);
    if (path === current || path === legacy) {
      const read = file.read.bind(file);
      file.read = async (...params: any[]) => {
        positions.push(params[3]);
        return read(...params);
      };
      file.readFile = () => assert.fail("whole-file read");
    }
    return file;
  };
  syncBuiltinESMExports();
  try {
    const tail = await admin.session("s", 3071, 2);
    assert.equal(tail.total, page.total);
    assert.deepEqual(tail.items, results.items);
    assert.ok(positions.length && positions.every(position => position > 48 * MiB));
  } finally {
    fs.open = original;
    syncBuiltinESMExports();
  }
  const deleted = await admin.deleteSession({ id: "s" });
  const trash = join(memory.root, "trash", deleted.trash_id, "sessions", "s", "episodes");
  assert.equal((await stat(join(trash, "2026-11.jsonl"))).size, 64 * MiB + 1);
  assert.equal((await stat(join(trash, "legacy.jsonl"))).size, 32 * MiB);
  assert.deepEqual(await memory.episodePaths("s"), []);
});

test("multibyte splits, blank lines, malformed rows and unterminated JSONL preserve page semantics", async () => {
  const { admin, dir, memory } = await fixture();
  const empty = await admin.session("s");
  assert.equal(empty.total, 0);
  assert.equal(empty.bytes, 0);
  const start = '{"type":"message","text":"';
  const text = "a".repeat(128 * 1024 - start.length - 1) + "鲸🐋";
  await writeFile(join(dir, "legacy.jsonl"), start + text + '"}\r\n\n[]\n{"bad":');
  await writeFile(join(dir, "2026-01.jsonl"), 'null\n{"text":"鲸"}');
  const result = await admin.session("s");
  assert.deepEqual(result.items.map(row => row.text), [text, "鲸"]);
  assert.equal(result.total, 2);
  assert.deepEqual(result.warnings, [
    "第 3 行记录损坏，已跳过", "已忽略最后一行未完成的记录", "第 1 行记录损坏，已跳过",
  ]);
  assert.equal((await admin.session("s", 1, 1, "鲸")).items[0].text, "鲸");
  await writeFile(join(memory.root, "sessions", "old.jsonl"), '{"text":"old"}');
  assert.equal((await admin.session("old")).items[0].text, "old");
});

test("archive cache invalidates on replacement, rejects hard links and detects changes during reads", async () => {
  const { dir, admin } = await fixture();
  const path = join(dir, "legacy.jsonl"), other = join(dir, "other");
  const message = (id: string) => JSON.stringify({ type: "message", persona_id: id }) + "\n";
  await writeFile(path, message("one"));
  assert.equal((await admin.catalog()).sessions.items[0].last_persona?.id, "one");
  await writeFile(other, message("two"));
  await rename(other, path);
  assert.equal((await admin.catalog()).sessions.items[0].last_persona?.id, "two");
  await link(path, other);
  await assert.rejects(admin.session("s"), /硬链接/);
  await unlink(other);
  await assert.rejects(withArchiveFile(path, async () => appendFile(path, message("three"))),
    (error: unknown) => error instanceof MemoryAdminError && error.status === 409);
  const result = await admin.session("s", 1, 1);
  assert.equal(result.total, 2);
  assert.equal(result.items[0].persona_id, "three");
});

test("only the selected page and each individual row have a byte ceiling", async () => {
  const { admin, dir } = await fixture();
  const path = join(dir, "2026-11.jsonl");
  const record = '{"text":"small"}'.padEnd(MiB) + "\n";
  for (let i = 0; i < 65; i++) await appendFile(path, record);
  await assert.rejects(admin.session("s", 0, 65),
    (e: unknown) => e instanceof MemoryAdminError && e.status === 413 && /减少每页/.test(e.message));
  assert.equal((await admin.session("s", 0, 64)).items.length, 64);
  assert.equal((await admin.session("s", 64, 64)).items.length, 1);
  await writeFile(path, "");
  await truncate(path, 64 * MiB + 1);
  await assert.rejects(admin.session("s", 0, 1),
    (e: unknown) => e instanceof MemoryAdminError && e.status === 413 && /单条/.test(e.message));
  assert.equal((await admin.catalog()).sessions.total, 1);
});

test("restoring an earlier snapshot invalidates cached row counts, last persona and positions", async () => {
  const { admin, dir } = await fixture();
  const path = join(dir, "2026-11.jsonl");
  await writeFile(path, '{"type":"message","persona_id":"first"}\n'.repeat(257));
  const backup = await admin.backup();
  await appendFile(path, '{"type":"message","persona_id":"later"}\n');
  assert.equal((await admin.session("s", 257, 1)).items[0].persona_id, "later");
  await admin.restore({ id: backup.id });
  const page = await admin.session("s", 256, 2);
  assert.equal(page.total, 257);
  assert.deepEqual(page.items.map(row => row.persona_id), ["first"]);
  assert.equal((await admin.catalog()).sessions.items[0].last_persona?.id, "first");
});
