/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { join, resolve } from "node:path";
import { boot } from "../core/index.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const saved = "synthetic-private-original", edited = "synthetic-private-edited";
const file = { filename: "sample.json", data: Buffer.from(JSON.stringify({
  name: "待编辑", prompt: "synthetic-card-text",
})).toString("base64") };

// The test service reads the child's own callback arguments, independently of
// the response that the host sends to the browser.
const adapter = (id: string) => `export function apply(ctx) {
  const service = ctx.get("personas");
  for (const api of [ctx.personas, service]) {
    if (typeof api.registerTransfer !== "function" || !api.list().some(p => p.id === "one"))
      throw Error("missing personas API");
    for (const key of ["get", "create", "grant", "confirm", "savePersona", "importPersona"])
      if (api[key] !== undefined) throw Error("unrestricted persona method " + key);
  }
  const calls = [];
  let fail = false;
  ctx.provide("${id}-probe", { read: () => calls, fail() { fail = true; } });
  service.registerTransfer({
    async parse({ filename, bytes }) {
      calls.push(["parse", filename]);
      if (fail) throw Error(Buffer.from(bytes).toString("utf8"));
      return JSON.parse(Buffer.from(bytes).toString("utf8"));
    },
    async serialize(persona) {
      calls.push(["serialize", persona]);
      if (fail) throw Error(persona.prompt);
      return { filename: "card.json", bytes: Buffer.from(JSON.stringify(persona)) };
    },
    async onImported(...args) { calls.push(["created", ...args]); },
  });
}`;

async function fixture(t: TestContext, ids = ["adapter"]) {
  const root = await temporaryDirectory("whale-persona-transfer-");
  let app: any;
  t.after(async () => { await app?.close(); });
  await mkdir(join(root, "config"));
  const configFile = join(root, "config/config.json");
  await writeFile(configFile, JSON.stringify({
    web: { port: 0, open_browser_on_start: false },
    providers: [{ id: "fixture", base_url: "https://unused.invalid/v1" }],
    models: [{ id: "chat", type: "chat", provider: "fixture", name: "Demo", model: "demo", enabled: true }],
    model_bindings: { chat: "chat" }, memory: { root: "memory" },
    channels: { web: { persona: "one", permission: "full" } },
    personas: {
      one: { name: "合成甲", file: "one.md", permission: "full", model: "chat" },
      two: { name: "合成乙", file: "two.md", permission: "off" },
    },
  }));
  await writeFile(join(root, "one.md"), saved);
  app = await boot(root);
  app.llm.chat = t.mock.fn(() => { throw Error("unexpected model request"); });
  for (const id of ids) {
    const dir = join(root, "plugins", id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "plugin.yaml"), JSON.stringify({
      id, name: "同名转换器", version: "1.0.0", description: "Isolated fixture", depends: ["personas"],
    }));
    await writeFile(join(dir, "index.ts"), adapter(id));
    const loaded = await app.runtime.loadPath(id);
    assert.equal(loaded.status, "active", loaded.error);
    assert.ok(loaded.execution.pid && loaded.execution.pid !== process.pid);
  }
  const origin = "http://127.0.0.1:" + app.web.server.address().port;
  const login = async () => {
    const res = await fetch(origin + "/api/login", { method: "POST", body: "{}" });
    assert.equal(res.status, 200);
    await res.json();
    return res.headers.get("set-cookie")!.split(";")[0];
  };
  const cookie = await login();
  // fetch() sets Sec-Fetch-Mode to cors. Only a top-level navigation obtains a tab.
  const openTab = async () => {
    const html = await new Promise<string>((done, reject) => {
      get(origin + "/", { headers: { cookie, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document",
        accept: "text/html" } }, res => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", chunk => { text += chunk; });
        res.on("end", () => done(text));
        res.on("error", reject);
      }).on("error", reject);
    });
    const id = html.match(/<meta name="wl-persona-tab" content="([a-f0-9]{32})"/)?.[1];
    assert.ok(id, "the console document must have a tab identifier");
    return id;
  };
  const tab = await openTab();
  const headers = { cookie, origin, referer: origin + "/", "content-type": "application/json",
    "sec-fetch-site": "same-origin", "sec-fetch-dest": "empty" };
  const read = async (path: string) => {
    const res = await fetch(origin + path, { headers });
    assert.equal(res.status, 200);
    return res.json();
  };
  const post = async (input: any, extra = {}): Promise<{ status: number; body: any }> => {
    const res = await fetch(origin + "/api/persona/transfer", {
      method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify({ tab, ...input }),
    });
    return { status: res.status, body: await res.json() };
  };
  const ok = async (input: any) => {
    const { status, body } = await post(input);
    assert.equal(status, 200, body.error);
    return body;
  };
  const blocked = async (input: any, extra = {}) => {
    const { status, body } = await post(input, extra);
    assert.ok(status >= 400 && status < 500, "expected rejection, got " + status);
    assert.doesNotMatch(JSON.stringify(body), /synthetic-/);
  };
  const list = () => ok({ action: "list" });
  const registration = async (plugin = "adapter") => {
    const row = (await list()).plugins.find((p: any) => p.id === plugin);
    assert.equal(row?.name, "同名转换器");
    assert.ok(row.canExport && row.canImport && row.instance);
    return { plugin, instance: row.instance };
  };
  const configRevision = (await read("/api/model-config")).revision;
  const revision = (await read("/api/persona?id=one")).revision;
  const recipient = await registration();
  const preview = (fields = ["prompt"]) => ok({ ...recipient, action: "previewExport", id: "one",
    fields, configRevision, revision });
  const calls = (plugin = "adapter") => app.runtime.services.get(plugin + "-probe").value.read();
  return { root, app, post, ok, login, blocked, openTab, origin, list, configFile, configRevision,
    registration, recipient, preview, calls };
}

test("host console delivers exactly the selected fields once to the designated child", async t => {
  const f = await fixture(t, ["adapter", "other"]);
  const other = await f.registration("other");
  const confirm = { ...f.recipient, action: "confirm", direction: "export" };
  const unauthorized = [
    [{ tab: await f.openTab() }, {}], [{ tab: "b".repeat(32) }, {}], [{ direction: "import" }, {}], [other, {}],
    [{}, { referer: f.origin + "/plugins/adapter/settings" }],
    [{ instance: other.instance }, {}], [{}, { cookie: await f.login() }], [{}, { cookie: "" }],
  ];
  for (const [override, headers] of unauthorized) {
    const { ticket } = await f.preview();
    await f.blocked({ ...confirm, ticket, ...override }, headers);
  }
  const canceled = await f.preview();
  await f.ok({ action: "cancel", ticket: canceled.ticket });
  await f.blocked({ ...confirm, ticket: canceled.ticket });
  assert.deepEqual(await f.calls(), []);
  for (const [field, value] of [["name", "合成甲"], ["prompt", saved]]) {
    const preview = await f.preview([field]);
    assert.equal(preview[field], value);
    const input = { ...confirm, ticket: preview.ticket };
    const answers = await Promise.all([f.post(input), f.post(input)]);
    assert.equal(answers.filter(r => r.status === 200).length, 1);
    const result = answers.find(r => r.status === 200)!.body;
    assert.equal(result.filename, "card.json");
    assert.deepEqual(JSON.parse(Buffer.from(result.data, "base64").toString()), { [field]: value });
    await f.blocked(input);
  }
  assert.deepEqual(await f.calls(), [["serialize", { name: "合成甲" }], ["serialize", { prompt: saved }]]);
  assert.deepEqual(await f.calls("other"), []);
  const { records } = await f.list();
  assert.ok(records.some((r: any) => r.plugin === "adapter" && r.action === "export" && r.persona && r.at && r.result));
  assert.doesNotMatch(JSON.stringify([records, f.app.logger.lines]), /synthetic-private-original/);
});

test("a parsed draft is never a grant; edited import creates once and keeps host edits private", async t => {
  const f = await fixture(t);
  const before = await readFile(f.configFile, "utf8");
  const parse = () => f.ok({ ...f.recipient, action: "parse", ...file, configRevision: f.configRevision });
  const confirm = { ...f.recipient, action: "confirm", direction: "import" };
  const canceled = await parse();
  await f.ok({ action: "cancel", ticket: canceled.ticket });
  await f.blocked({ ...confirm, ticket: canceled.ticket });
  await f.blocked({ ...confirm, ticket: (await parse()).ticket });
  const draft = await parse();
  assert.equal(draft.prompt, "synthetic-card-text");
  const edit = { ...f.recipient, action: "previewImport", ticket: draft.ticket, name: "新角色", prompt: edited };
  const approved = await f.ok(edit);
  assert.equal(approved.prompt, edited);
  assert.notEqual(approved.ticket, draft.ticket);
  await f.blocked(edit);
  assert.equal(await readFile(f.configFile, "utf8"), before);
  const input = { ...confirm, ticket: approved.ticket };
  const results = await Promise.all([f.post(input), f.post(input)]);
  const successful = results.filter(r => r.status === 200);
  assert.equal(successful.length, 1);
  assert.deepEqual(successful[0].body, { created: true, configRevision: f.app.modelConfig.snapshot().revision });
  await f.blocked(input);
  const disk = JSON.parse(await readFile(f.configFile, "utf8"));
  assert.equal(disk.channels.web.persona, "one");
  assert.equal(Object.keys(disk.personas).length, 3);
  const created: any = Object.values(disk.personas).find((p: any) => p.name === "新角色");
  assert.equal(created.permission, "ask");
  assert.equal(created.model, null);
  assert.equal(await readFile(resolve(f.root, created.file), "utf8"), edited);
  assert.equal(await readFile(join(f.root, "one.md"), "utf8"), saved);
  await t.waitFor(async () => {
    assert.deepEqual(await f.calls(), [...Array(3).fill(["parse", "sample.json"]), ["created"]]);
  });
  assert.equal(f.app.llm.chat.mock.callCount(), 0);
  const { records } = await f.list();
  assert.ok(records.some((r: any) => r.action === "import" && r.plugin === "adapter"));
  const audit = JSON.stringify([records, f.app.logger.lines]);
  for (const sensitive of [edited, "synthetic-card-text", file.data, draft.ticket, approved.ticket])
    assert.equal(audit.includes(sensitive), false);
});

test("a saved-file change or a replacement plugin instance invalidates the old preview", async t => {
  const f = await fixture(t);
  const confirm = { ...f.recipient, action: "confirm", direction: "export" };
  const first = await f.preview();
  await writeFile(join(f.root, "one.md"), "synthetic-private-replaced");
  await f.blocked({ ...confirm, ticket: first.ticket });
  assert.deepEqual(await f.calls(), []);
  await writeFile(join(f.root, "one.md"), saved);
  const { ticket } = await f.preview();
  await f.app.runtime.action("adapter", "stop");
  assert.equal((await f.list()).plugins.length, 0);
  await f.app.runtime.action("adapter", "start");
  const fresh = await f.registration();
  assert.notEqual(fresh.instance, f.recipient.instance);
  await f.blocked({ ...confirm, ticket, ...fresh });
  await f.blocked({ ...confirm, ticket });
  assert.deepEqual(await f.calls(), []);
});

test("child exceptions cannot echo a card or prompt, and an unsuccessful export consumes the grant", async t => {
  const f = await fixture(t);
  await f.app.runtime.services.get("adapter-probe").value.fail();
  await f.blocked({ ...f.recipient, action: "parse", ...file, configRevision: f.configRevision });
  const { ticket } = await f.preview();
  const input = { ...f.recipient, action: "confirm", direction: "export", ticket };
  await f.blocked(input);
  await f.blocked(input);
  assert.deepEqual(await f.calls(), [["parse", "sample.json"], ["serialize", { prompt: saved }]]);
  const { records } = await f.list();
  assert.ok(records.some((r: any) => r.action === "export" && r.result.includes("失败")));
  const audit = JSON.stringify([records, f.app.logger.lines]);
  for (const marker of [saved, "synthetic-card-text", file.data, ticket]) assert.equal(audit.includes(marker), false);
});
