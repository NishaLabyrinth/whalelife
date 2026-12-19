/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { PersonaTransferRegistry, PersonaTransfers } from "../core/persona-transfer.ts";

const tab = "a".repeat(32);
const card = { filename: "in.json", data: Buffer.from("synthetic").toString("base64") };
function setup(t: TestContext) {
  const registry = new PersonaTransferRegistry(), plugin = new AbortController();
  const payloads: unknown[] = [], imports: unknown[] = [], records: unknown[] = [];
  const state = { time: Date.now(), revision: "config1", allowed: true, memoryMaintenance: false,
    draft: { name: "合成角色", prompt: "合成正文" } as any, onRead: () => {}, onWrite: () => {} };
  registry.register("parent/adapter", "格式转换器", plugin.signal, {
    parse() { return state.draft; },
    serialize(persona) {
      payloads.push(persona);
      return { filename: "card.json", bytes: Buffer.from(JSON.stringify(persona)) };
    },
  }, () => true);
  const services: any = {
    sessions: state,
    logger: { info(_message: string, record: unknown) { records.push(record); } },
    modelConfig: {
      snapshot: () => ({ revision: state.revision, personas: [{ id: "one", name: "甲" }, { id: "two", name: "乙" }] }),
      async importPersona(value: any, guard: () => void) {
        state.onWrite();
        guard();
        imports.push(value);
        return { persona: { id: "created" }, config: { revision: "config2" } };
      },
    },
    personaFiles: { async get(id: string) {
      state.onRead();
      return { revision: "old", prompt: "合成提示词" + id };
    } },
    memory: { serial(fn: () => unknown) { return fn(); } },
  };
  const controller = new PersonaTransfers(registry, services, () => state.time);
  t.after(() => { controller.reset(); plugin.abort(); });
  const target = { plugin: "parent/adapter", instance: registry.list()[0].instance };
  const call = (input: any): Promise<any> => controller.handle({ tab, ...target, ...input }, "login", plugin.signal, () => state.allowed);
  const preview = (overrides = {}) => call({ action: "previewExport", configRevision: "config1", id: "one", fields: ["name"], ...overrides });
  const parse = () => call({ action: "parse", configRevision: "config1", ...card });
  const edit = (ticket: string) => call({ action: "previewImport", ticket, name: "编辑后", prompt: "编辑正文" });
  const confirm = (ticket: string, direction = "export", extra = {}) => call({ action: "confirm", ticket, direction, ...extra });
  return { state, controller, payloads, imports, records, plugin, call, preview, parse, edit, confirm };
}

test("one deadline covers parsing, editing and final consent; no stale import after a restart", async t => {
  const f = setup(t);
  const parsed = await f.parse();
  f.state.time += 119_000;
  const approved = await f.edit(parsed.ticket);
  f.state.time += 1_000;
  await assert.rejects(f.confirm(approved.ticket, "import"), /失效/);
  const next = await f.edit((await f.parse()).ticket);
  f.controller.reset();
  await assert.rejects(f.confirm(next.ticket, "import"), /失效/);
  assert.equal(f.imports.length, 0);
});

test("recheck plugin lifetime, session and deadline after an async read and before creating", async t => {
  for (const cause of ["expired", "revoked", "plugin", "maintenance"]) {
    const f = setup(t);
    const invalidate = (subject: ReturnType<typeof setup>) => {
      if (cause === "expired") subject.state.time += 120_000;
      if (cause === "revoked") subject.state.allowed = false;
      if (cause === "plugin") subject.plugin.abort();
      if (cause === "maintenance") subject.state.memoryMaintenance = true;
    };
    const { ticket } = await f.preview();
    f.state.onRead = () => invalidate(f);
    await assert.rejects(f.confirm(ticket));
    assert.deepEqual(f.payloads, []);
    const g = setup(t);
    const item = await g.edit((await g.parse()).ticket);
    g.state.onWrite = () => invalidate(g);
    await assert.rejects(g.confirm(item.ticket, "import"));
    assert.deepEqual(g.imports, []);
  }
});

test("only the last exact field selection can be confirmed, and a config change invalidates both directions", async t => {
  const f = setup(t);
  const first = await f.preview({ fields: ["prompt"] });
  const second = await f.preview({ id: "two" });
  await assert.rejects(f.confirm(first.ticket));
  await f.confirm(second.ticket);
  assert.deepEqual(f.payloads, [{ name: "乙" }]);
  const third = await f.preview();
  await assert.rejects(f.confirm(third.ticket, "export", { id: "two", fields: ["name", "prompt"] }));
  await assert.rejects(f.confirm(third.ticket), /失效/);
  assert.equal(f.payloads.length, 1);
  const outdated = await f.preview();
  f.state.revision = "config2";
  await assert.rejects(f.confirm(outdated.ticket), /变化/);
  f.state.revision = "config1";
  await assert.rejects(f.confirm(outdated.ticket), /失效/);
  const editing = await f.edit((await f.parse()).ticket);
  f.state.revision = "config3";
  await assert.rejects(f.confirm(editing.ticket, "import"), /变化/);
  assert.deepEqual(f.imports, []);
  assert.equal(f.payloads.length, 1);
});

test("unsupported fields and card metadata never silently cross the adapter boundary", async t => {
  const f = setup(t);
  await assert.rejects(f.preview({ revision: "old-window" }), /变化/);
  for (const fields of [[], ["avatar"], ["prompt", "model"], ["name", "name"], ["history"]])
    await assert.rejects(f.preview({ fields }));
  for (const key of ["avatar", "id", "memory", "permission", "model", "activate"]) {
    f.state.draft = { name: "甲", prompt: "内部测试", [key]: "extra" };
    await assert.rejects(f.parse());
  }
  for (const prompt of ["", "鲸".repeat(12000), "\ud800"]) {
    f.state.draft = { name: "甲", prompt };
    await assert.rejects(f.parse());
  }
  assert.deepEqual(f.payloads, []);
  assert.deepEqual(f.imports, []);
});

test("the host keeps a bounded history without file names, draft text or reusable credentials", async t => {
  const f = setup(t);
  for (let i = 0; i < 52; i++) await f.call({ action: "cancel", ticket: (await f.parse()).ticket });
  const { records } = await f.call({ action: "list" });
  assert.equal(records.length, 50);
  assert.equal(f.records.length, 52);
  assert.deepEqual(Object.keys(records[0]).sort(), ["action", "at", "persona", "plugin", "result"]);
  assert.doesNotMatch(JSON.stringify(f.records), /in\.json|合成|login|config1|ticket|instance/);
});
