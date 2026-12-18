/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { ModelConfig, ModelConfigError } from "../core/model-config.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

async function fixture() {
  const root = await temporaryDirectory("whale-persona-import-");
  const configDir = join(root, "config"), dir = join(root, "data", "personas");
  await mkdir(configDir);
  await mkdir(dir, { recursive: true });
  const file = join(configDir, "config.json");
  const original = {
    providers: [], models: [], memory: { root: "data" },
    channels: { web: { persona: "active", permission: "full" } },
    personas: {
      active: { name: "合成  角色", permission: "full", file: "data/personas/active.md" },
      unnamed: { permission: "off", file: "data/personas/unnamed.md" },
    },
  };
  await writeFile(file, JSON.stringify(original));
  for (const id of Object.keys(original.personas)) await writeFile(join(dir, id + ".md"), "old-" + id);
  const messages: unknown[] = [];
  const manager = new ModelConfig(root, structuredClone(original), {
    secrets: [], info(...args: unknown[]) { messages.push(args); },
  } as any);
  const draft = { name: "新人格", prompt: "SYNTHETIC_PRIVATE_PROMPT\n新的一行", configRevision: manager.revision };
  const unchanged = async () => {
    assert.equal(await readFile(file, "utf8"), JSON.stringify(original));
    assert.equal(manager.revision, draft.configRevision);
    assert.deepEqual(manager.config.personas, original.personas);
    assert.deepEqual(await readdir(configDir), ["config.json"]);
    assert.deepEqual((await readdir(dir)).sort(), ["active.md", "unnamed.md"]);
    assert.equal(await readFile(join(dir, "active.md"), "utf8"), "old-active");
    assert.doesNotMatch(JSON.stringify(messages), /SYNTHETIC_PRIVATE/);
  };
  return { manager, draft, original, dir, file, messages, unchanged };
}

test("persona import snapshots the confirmation, creates only a new default persona and cannot activate it", async () => {
  const { manager, draft, original, file, dir, messages } = await fixture();
  const input = { ...draft };
  const saving = manager.importPersona(input, () => {});
  Object.assign(input, { name: "被篡改", prompt: "已变更", activate: true, id: "active" });
  const { persona, config } = await saving;
  assert.match(persona.id, /^persona_[a-f0-9]{32}$/);
  assert.equal(config.activePersona, "active");
  const stored = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(stored.channels, original.channels);
  assert.deepEqual(stored.personas.active, original.personas.active);
  assert.deepEqual(stored.personas[persona.id], {
    name: draft.name, file: join(dir, persona.id + ".md"), permission: "ask", model: null,
  });
  assert.equal(await readFile(stored.personas[persona.id].file, "utf8"), draft.prompt);
  assert.deepEqual(manager.config.personas, stored.personas);
  assert.doesNotMatch(JSON.stringify(messages), /SYNTHETIC_PRIVATE/);
});

test("persona import rejects unexpected fields, name collisions and invalid content without changes", async () => {
  const { manager, draft, unchanged } = await fixture();
  for (const field of ["id", "model", "permission", "activate", "memory", "history", "avatar", "file", "__proto__"]) {
    await assert.rejects(manager.importPersona({ ...draft, [field]: "active" }, () => {}), ModelConfigError);
  }
  for (const change of [
    { name: "  合成　角色  " }, { name: "unnamed" }, { name: "\t" }, { name: "a".repeat(101) },
    { prompt: " " }, { prompt: "鲸".repeat(11_000) }, { prompt: "\ud800" }, { name: "\udfff" },
  ]) {
    await assert.rejects(manager.importPersona({ ...draft, ...change }, () => {}), error =>
      error instanceof ModelConfigError && !error.message.includes(draft.prompt));
  }
  await assert.rejects(manager.importPersona(draft, undefined as any), ModelConfigError);
  await unchanged();
});

test("concurrent imports cannot reuse a stale config revision or duplicate an existing name", async () => {
  const { manager, draft, dir } = await fixture();
  const results = await Promise.allSettled([
    manager.importPersona(draft, () => {}),
    manager.importPersona({ ...draft, name: "并发中的另一位" }, () => {}),
  ]);
  assert.equal(results[0].status, "fulfilled");
  assert.equal(results[1].status, "rejected");
  assert.equal(results[1].reason.status, 409);
  await assert.rejects(manager.importPersona({ ...draft, configRevision: manager.revision }, () => {}), /同名/);
  assert.equal((await readdir(dir)).length, 3);
});

test("persona import rechecks permission after queueing and rolls back prompt if revoked before configuration commit", async () => {
  const { manager, draft, dir, unchanged } = await fixture();
  let revoked = false;
  const queued = manager.importPersona(draft, () => { if (revoked) throw Error("已取消"); });
  revoked = true;
  await assert.rejects(queued, /已取消/);
  await unchanged();
  await assert.rejects(manager.importPersona(draft, () => {
    if (readdirSync(dir).some(name => /^persona_.*\.md$/.test(name))) throw Error("实例已停用");
  }), /实例已停用/);
  await unchanged();
  await manager.importPersona(draft, () => {});
  assert.equal((await readdir(dir)).length, 3);
});

test("a failed write never publishes a config pointing at a missing persona", async () => {
  const { manager, draft, file } = await fixture();
  const disk = JSON.parse(await readFile(file, "utf8"));
  disk.memory.root = "data/personas/active.md";
  const before = JSON.stringify(disk);
  await writeFile(file, before);
  await assert.rejects(manager.importPersona(draft, () => {}), { status: 409 });
  await assert.rejects(manager.importPersona({ ...draft, configRevision: manager.revision }, () => {}));
  assert.equal(await readFile(file, "utf8"), before);
  assert.deepEqual(manager.config.personas, disk.personas);
});
