/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { randomUUID } from "node:crypto";

const card = { id: "deck/card", name: "名片 <插件>", instance: "v1", canImport: true, canExport: true };
const nonce = "a".repeat(32);
const response = (body: unknown) => Response.json(body);

async function fixture(t: TestContext, options: { nonce?: string; plugins?: any[]; locks?: boolean } = {}) {
  const calls: any[] = [], toasts: string[] = [], downloads: any[] = [], channels: BroadcastChannel[] = [];
  const app: any = {
    state: { page: "personas", config: { revision: "old", personas: [{ id: "one", name: "小雪" }] },
      personaSelection: "one", personaDrafts: {
        one: { revision: "prompt-version", configRevision: "old", name: "小雪", prompt: "合成提示词", dirty: false },
        two: { revision: "two-original", configRevision: "old", name: "其它", prompt: "保留另一个草稿", dirty: true },
      } },
    render() {}, toast(message: string) { toasts.push(message); },
  };
  function install(key: string, value: any) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => { if (before) Object.defineProperty(globalThis, key, before); else Reflect.deleteProperty(globalThis, key); });
  }
  const node = (props: any = {}): any => {
    const events = new Map<string, (event: any) => void>();
    return { ...props, addEventListener(name: string, listener: any) { events.set(name, listener); },
      click(isTrusted = true, detail = 1) { return events.get("click")?.({ isTrusted, detail }); },
      focus() {}, replaceChildren() { this.innerHTML = ""; } };
  };
  const trigger = node(), direction = node({ dataset: { direction: "export" } });
  const nodes: Record<string, any> = {
    "[data-step]": node({ querySelectorAll: () => [direction] }),
    "[name=plugin]": node({ value: card.id }), "[name=persona]": node({ value: "one" }),
    "[name=name]": node({ checked: true }), "[name=prompt]": node({ checked: false }),
    "[name=file]": node({ files: [new File(["synthetic"], "card.dat")] }),
  };
  const get = (key: string) => nodes[key] ||= node();
  const dialog = {
    open: false, setAttribute() {}, showModal() { this.open = true; }, close() { this.open = false; },
    replaceChildren() { get("[data-step]").replaceChildren(); }, remove() {}, querySelector: get,
    querySelectorAll: (key: string) => key === "[data-dismiss]" ? [get(key)] : [get("[data-next]"), get("[data-back]")],
  };
  app.content = { querySelector: () => trigger };
  let removed = false;
  const window: any = new EventTarget();
  window.top = window;
  t.after(() => { for (const channel of channels) channel.close(); if (dialog.open) get("[data-dismiss]").onclick(); });
  install("window", window);
  install("document", {
    body: { append() {} }, querySelector: (key: string) => key.startsWith("meta") && !removed
      ? { content: options.nonce ?? nonce, remove() { removed = true; } }
      : dialog.open ? dialog : null,
    createElement: (key: string) => key === "dialog" ? dialog : { click() { downloads.push(this); } },
  });
  const locks = { blocked: false, request: async (_key: string, _opts: any, action: any) => action(locks.blocked ? null : {}) };
  install("navigator", options.locks === false ? {} : { locks });
  install("BroadcastChannel", class extends BroadcastChannel {
    constructor(name: string) { super(name); channels.push(this); }
  });
  const results: any = {
    list: () => response({ plugins: options.plugins ?? [card], records: [{ at: new Date().toISOString(),
      plugin: "deck/<script>", persona: "one", result: "取消", action: "export" }] }),
    previewExport: () => response({ name: "小雪", prompt: "\n<img src=x>\r\n", ticket: "export-ticket" }),
    parse: () => response({ ticket: "draft-ticket", name: "新人格", prompt: "</textarea><script>" }),
    previewImport: (p: any) => response({ name: p.name, prompt: p.prompt, ticket: "create-ticket" }),
    confirm: (p: any) => response(p.direction === "import" ? { created: true, configRevision: "new" }
      : { filename: "demo.json", data: "e30=" }),
  };
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    if (path === "/api/model-config") return response({ ...app.state.config, revision: "new" });
    assert.equal(path, "/api/persona/transfer");
    assert.equal(init.method, "POST");
    const input = JSON.parse(String(init.body));
    assert.equal(input.tab, nonce);
    calls.push(input);
    return results[input.action]?.(input) ?? response({ ok: true });
  });
  const module = await import(new URL("../core/ui/persona-transfer.js?" + randomUUID(), import.meta.url).href);
  module.bindPersonaTransfer(app);
  const open = async () => {
    trigger.click();
    await new Promise(resolve => setImmediate(resolve));
  };
  return { app, locks, removed, dialog, calls, toasts, downloads, trigger, direction, get, open, results, channels,
    actions: () => calls.map(c => c.action), body: () => get("[data-step]").innerHTML, next: get("[data-next]") };
}

test("only a trusted control on the host page can start the transfer", async t => {
  const f = await fixture(t, { plugins: [] });
  assert.ok(f.removed);
  f.trigger.click(false);
  assert.equal(f.dialog.open, false);
  await f.open();
  assert.deepEqual(f.actions(), ["list"]);
  assert.equal(f.next.hidden, true);
  assert.match(f.body(), /暂无可用插件/);
  assert.match(f.body(), /最近的授权记录/);
  assert.doesNotMatch(f.body(), /<script>/);
});

test("a missing document nonce never falls back to a caller-supplied token", async t => {
  const f = await fixture(t, { nonce: "" });
  await f.open();
  assert.equal(f.dialog.open, false);
  assert.equal(f.calls.length, 0);
});

test("export previews only checked fields and uses exactly one trusted confirmation", async t => {
  const f = await fixture(t);
  await f.open();
  f.direction.click();
  f.get("[name=name]").checked = false;
  await f.next.click();
  assert.deepEqual(f.actions(), ["list"]);
  f.get("[name=prompt]").checked = true;
  await f.next.click();
  assert.deepEqual(f.calls[1], { tab: nonce, action: "previewExport", plugin: card.id, instance: card.instance,
    configRevision: "old", id: "one", fields: ["prompt"], revision: "prompt-version" });
  assert.match(f.body(), /名称不导出/);
  assert.equal(f.get("pre").textContent, "\n<img src=x>\r\n");
  assert.match(f.body(), /交付后无法收回/);
  assert.match(f.body(), /名片 &lt;插件&gt;/);
  assert.ok(f.body().includes(card.id));
  assert.doesNotMatch(f.body(), /<img|export-ticket/);
  f.next.click(false);
  f.next.click(true, 2);
  assert.equal(f.calls.length, 2);
  await Promise.all([f.next.click(), f.next.click()]);
  assert.deepEqual(f.actions(), ["list", "previewExport", "confirm"]);
  assert.deepEqual(f.calls[2], { tab: nonce, action: "confirm", ticket: "export-ticket",
    plugin: card.id, instance: card.instance, direction: "export" });
  assert.equal(f.downloads[0].download, "demo.json");
  assert.match(f.downloads[0].href, /^blob:/);
  assert.equal(f.dialog.open, false);
  assert.equal(f.body(), "");
});

test("unsaved and stale drafts prevent previews, including another editor opened before confirmation", async t => {
  const f = await fixture(t);
  await f.open();
  f.direction.click();
  const draft = f.app.state.personaDrafts.one;
  draft.dirty = true;
  await f.next.click();
  assert.match(f.get(".form-error").textContent, /未保存/);
  draft.dirty = false;
  draft.configRevision = "stale";
  await f.next.click();
  assert.match(f.get(".form-error").textContent, /配置已更改/);
  draft.configRevision = "old";
  await f.next.click();
  f.locks.blocked = true;
  await f.next.click();
  assert.deepEqual(f.actions(), ["list", "previewExport", "cancel"]);
  assert.equal(f.calls[2].ticket, "export-ticket");
  assert.equal(f.downloads.length, 0);
  assert.ok(f.next.hidden);
});

test("LAN fallback checks other same-origin windows without passing private text", async t => {
  const f = await fixture(t, { locks: false });
  const peer = new BroadcastChannel(f.channels[0].name);
  const seen: any[] = [];
  peer.onmessage = ({ data }) => {
    seen.push(data);
    peer.postMessage({ blocked: data.check });
  };
  await f.open();
  f.direction.click();
  await f.next.click();
  assert.deepEqual(Object.keys(seen[0]).sort(), ["check", "id"]);
  assert.deepEqual(f.actions(), ["list"]);
  assert.match(f.get(".form-error").textContent, /未保存/);
});

test("import parses after a user action, previews the edited values and creates only once", async t => {
  const f = await fixture(t);
  await f.open();
  assert.match(f.body(), /插件会收到整个文件/);
  const file = f.get("[name=file]");
  const original = file.files;
  file.files = [{ size: 4194305 }];
  await f.next.click();
  assert.deepEqual(f.actions(), ["list"]);
  file.files = original;
  await f.next.click();
  assert.equal(f.calls[1].data, Buffer.from("synthetic").toString("base64"));
  assert.equal(f.get("[name=prompt]").value, "</textarea><script>");
  assert.doesNotMatch(f.body(), /<script>/);
  f.get("[name=name]").value = "小雪";
  await f.next.click();
  assert.match(f.get(".form-error").textContent, /换一个/);
  f.get("[name=name]").value = "小夏";
  f.get("[name=prompt]").value = "<编辑后的内容>";
  await f.next.click();
  assert.equal(f.calls[2].ticket, "draft-ticket");
  assert.equal(f.calls[2].prompt, "<编辑后的内容>");
  assert.equal(f.get("pre").textContent, "<编辑后的内容>");
  assert.doesNotMatch(f.body(), /<textarea|<input|<编辑后的内容>/);
  assert.equal(f.next.textContent, "确认创建");
  await Promise.all([f.next.click(), f.next.click()]);
  assert.deepEqual(f.actions(), ["list", "parse", "previewImport", "confirm"]);
  assert.deepEqual(f.calls[3], { tab: nonce, action: "confirm", plugin: card.id, instance: card.instance,
    direction: "import", ticket: "create-ticket" });
  assert.equal(f.app.state.personaSelection, "one");
  assert.equal(f.app.state.personaDrafts.two.prompt, "保留另一个草稿");
  assert.ok(f.app.state.personaDrafts.two.dirty);
  assert.equal(f.app.state.personaDrafts.two.configRevision, "new");
  assert.equal(f.app.state.personaDrafts.two.revision, "two-original");
});

test("cancel closes and revokes an outstanding ticket even if parsing finishes late", async t => {
  const f = await fixture(t);
  await f.open();
  let complete!: (response: Response) => void;
  f.results.parse = () => new Promise<Response>(resolve => { complete = resolve; });
  const pending = f.next.click();
  await new Promise(resolve => setImmediate(resolve));
  f.get("[data-dismiss]").onclick();
  complete(response({ ticket: "late", name: "late", prompt: "do not show" }));
  await pending;
  assert.equal(f.dialog.open, false);
  assert.equal(f.body(), "");
  assert.deepEqual(f.actions(), ["list", "parse", "cancel"]);
  assert.equal(f.calls[2].ticket, "late");
});

test("import preview keeps the two minute window of the original parse", async t => {
  const f = await fixture(t);
  await f.open();
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await f.next.click();
  elapsed = 100000;
  t.mock.timers.tick(elapsed);
  await f.next.click();
  assert.equal(f.next.textContent, "确认创建");
  t.mock.timers.tick(20001);
  assert.ok(f.next.hidden);
  assert.equal(f.body(), "");
  assert.deepEqual(f.actions(), ["list", "parse", "previewImport", "cancel"]);
  assert.equal(f.calls.at(-1).ticket, "create-ticket");
});

test("expiration and configuration conflicts remove previews without replaying a confirmation", async t => {
  const f = await fixture(t);
  await f.open();
  f.direction.click();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await f.next.click();
  t.mock.timers.tick(120001);
  assert.ok(f.next.hidden);
  assert.equal(f.body(), "");
  await f.next.click();
  assert.deepEqual(f.actions(), ["list", "previewExport", "cancel"]);
  await f.get("[data-back]").click();
  f.direction.click();
  await f.next.click();
  f.results.confirm = () => Response.json({ error: "配置已变更" }, { status: 409 });
  await f.next.click();
  assert.equal(f.get(".form-error").textContent, "配置已变更");
  assert.equal(f.body(), "");
  await f.next.click();
  assert.equal(f.calls.filter(c => c.action === "confirm").length, 1);
  assert.equal(f.downloads.length, 0);
});
