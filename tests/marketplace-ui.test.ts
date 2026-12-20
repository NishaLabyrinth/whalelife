/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";

const tab = "a".repeat(32);
const trusted = { isTrusted: true };
const plugin = { id: "agent", version: "1.1.0", name: "<助手>", install: false, update: false };
const request = {
  plugin: plugin.id, pluginVersion: plugin.version, action: "install", requestId: "r1",
  status: "pending", source: "community", name: "<合成插件>", id: "target", version: "1.2.3",
  steps: [{ name: "<父插件>", id: "parent", version: "1.0.0", action: "enable" },
    { name: "<合成插件>", id: "target", version: "1.2.3", action: "install" }],
};

async function page(t: TestContext, nonce = tab) {
  const calls: any[] = [], messages: string[] = [];
  const snapshot = { revision: "r0", plugins: [plugin, { ...plugin, id: "other", name: "其他", install: true }],
    requests: [{ ...request, expiresAt: Date.now() + 60000 },
      { ...request, requestId: "r2", expiresAt: 1 },
      { ...request, requestId: "r3", status: "failed", message: "<出错>" }] };
  let next = Response.json(snapshot);
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    calls.push({ path, data: init.body && JSON.parse(String(init.body)) });
    return init.body ? next : Response.json(snapshot);
  });
  function install(key: string, value: any) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (before) Object.defineProperty(globalThis, key, before); else Reflect.deleteProperty(globalThis, key); });
  }
  let removed = false, arm: (event: typeof trusted) => void;
  const doc = {
    querySelector(key: string) {
      if (key === 'meta[name="wl-market-tab"]') return { content: nonce, remove() { removed = true; } };
      if (key === "#dialog-form [type=submit]") return {
        addEventListener(event: string, fn: typeof arm) { assert.equal(event, "click"); arm = fn; },
      };
    },
    getElementById() { return null; },
  };
  install("document", doc);
  const win: any = {};
  win.top = win;
  install("window", win);
  const ui = await import(new URL("../core/ui/marketplace.js?" + randomUUID(), import.meta.url).href);
  assert.ok(removed);
  const controls: Record<string, any> = {};
  const get = (key: string) => controls[key] ??= { focus() {}, setAttribute() {}, querySelector: get };
  const review = { dataset: { marketplaceReview: "r1" } } as any;
  const decline = { dataset: { marketplaceDecline: "r1" } } as any;
  const panel = Object.assign(get("#marketplace-panel"), { ownerDocument: doc, querySelectorAll: () => [review, decline] });
  let modal: any;
  const app = {
    state: { page: "plugins" }, content: { querySelector: get, ownerDocument: doc, querySelectorAll: () => [] },
    dialog(title: string, html: string, submit: (data: Map<string, string>) => Promise<void>, label: string) {
      modal = { title, html, submit, label };
    },
    toast(message: string) { messages.push(message); },
    refreshStatus: t.mock.fn(async () => {}), render: t.mock.fn(),
  };
  ui.bindMarketplace(app);
  await setImmediate();
  assert.ok(panel.hidden);
  get("[data-marketplace-toggle]").onclick();
  await setImmediate();
  assert.ok(!panel.hidden);
  return { get, calls, panel, app, review, decline, snapshot, messages, get modal() { return modal; },
    reply(response: Response) { next = response; },
    async confirm(values: Record<string, string> = {}) { arm(trusted); return modal.submit(new Map(Object.entries(values))); } };
}

test("management shows only actionable requests, escapes external text and keeps the tab key private", async t => {
  const f = await page(t);
  assert.equal(f.get("[data-marketplace-count]").textContent, "1 待确认");
  assert.match(f.panel.innerHTML, /已过期/);
  assert.match(f.panel.innerHTML, /失败/);
  assert.match(f.panel.innerHTML, /&lt;出错&gt;/);
  assert.match(f.panel.innerHTML, /自主安装 · 每次确认[\s\S]*自主更新 · 每次确认/);
  assert.doesNotMatch(f.panel.innerHTML, /data-marketplace-review="r2"|<合成插件>|<助手>/);
  assert.ok(!f.panel.innerHTML.includes(tab));
  assert.ok(f.calls.every(c => c.path === "/api/marketplace" && !c.data));
});

test("permissions apply independently to the selected requester and version without approving any existing request", async t => {
  const f = await page(t);
  f.get("[data-marketplace-plugin]").onchange({ target: { value: "other" } });
  f.get("[data-marketplace-edit]").onclick(trusted);
  assert.match(f.modal.html, /其他[\s\S]*v1\.1\.0/);
  assert.match(f.modal.html, /name="install"[\s\S]*value="allow" selected/);
  assert.doesNotMatch(f.modal.html, /name="update"[\s\S]*value="allow" selected/);
  await f.confirm({ install: "confirm", update: "allow" });
  assert.deepEqual(f.calls.filter(c => c.data), [{ path: "/api/marketplace/settings",
    data: { revision: "r0", plugin: "other", version: "1.1.0", install: false, update: true, tab } }]);
});

test("single approval previews the exact source and plan, applies once and refreshes installed plugins", async t => {
  const f = await page(t);
  f.review.onclick(trusted);
  assert.match(f.modal.html, /&lt;助手&gt;[\s\S]*社区[\s\S]*启用[\s\S]*&lt;父插件&gt;[\s\S]*安装[\s\S]*v1\.2\.3/);
  assert.ok(!f.modal.html.includes(tab));
  await assert.rejects(f.modal.submit(new Map()));
  f.reply(Response.json({ ...f.snapshot, requests: [{ ...request, status: "applied", message: "安装完成" }] }));
  await f.confirm();
  await assert.rejects(f.confirm());
  assert.deepEqual(f.calls.filter(c => c.data), [{ path: "/api/marketplace/decide", data: { requestId: "r1", approve: true, tab } }]);
  assert.equal(f.app.refreshStatus.mock.callCount(), 1);
  assert.equal(f.app.render.mock.callCount(), 1);
  assert.equal(f.get("[data-marketplace-count]").textContent, "");
});

test("decline changes only this request, and navigation invalidates old approvals", async t => {
  const f = await page(t);
  f.decline.onclick(trusted);
  f.reply(Response.json({ ...f.snapshot, requests: [{ ...request, status: "declined" }] }));
  await f.confirm();
  assert.match(f.panel.innerHTML, /已拒绝/);
  assert.equal(f.app.render.mock.callCount(), 0);
  await f.get("[data-marketplace-refresh]").onclick();
  f.review.onclick(trusted);
  f.app.state.page = "chat";
  await assert.rejects(f.confirm());
  assert.deepEqual(f.calls.filter(c => c.data), [{ path: "/api/marketplace/decide", data: { requestId: "r1", approve: false, tab } }]);
});

test("no POST from an untrusted click or a missing tab credential", async t => {
  const f = await page(t, "invalid");
  f.review.onclick({ isTrusted: false });
  assert.equal(f.messages.length, 0);
  f.review.onclick(trusted);
  f.get("[data-marketplace-edit]").onclick(trusted);
  assert.equal(f.modal, undefined);
  assert.match(f.messages[0], /刷新主干控制台/);
  assert.ok(!f.calls.some(c => c.data));
});

test("a completed HTTP request is not an update success if the host rolled back", async t => {
  const f = await page(t);
  Object.assign(f.snapshot.requests[0], { source: "official", action: "update",
    steps: [{ action: "update", id: "target", name: "合成插件", version: "1.2.3" }] });
  await f.get("[data-marketplace-refresh]").onclick();
  f.review.onclick(trusted);
  assert.match(f.modal.html, /更新[\s\S]*官方/);
  const row = { ...f.snapshot.requests[0], status: "failed", message: "已恢复原版" };
  f.reply(Response.json({ ...f.snapshot, requests: [row] }));
  await f.confirm();
  assert.match(f.panel.innerHTML, /已恢复原版[\s\S]*失败/);
  assert.deepEqual(f.messages, ["已恢复原版"]);
  assert.equal(f.app.render.mock.callCount(), 0);
});

test("a failed POST refreshes local status without replay, including after a stale manual refresh", async t => {
  const f = await page(t);
  f.review.onclick(trusted);
  await f.get("[data-marketplace-refresh]").onclick();
  await assert.rejects(f.confirm());
  f.review.onclick(trusted);
  f.reply(Response.json({ error: "计划已变化" }, { status: 409 }));
  await assert.rejects(f.confirm(), /计划已变化/);
  await setImmediate();
  await assert.rejects(f.confirm());
  assert.equal(f.calls.filter(c => c.data).length, 1);
  assert.equal(f.calls.at(-1).path, "/api/marketplace");
  assert.equal(f.app.render.mock.callCount(), 0);
});
