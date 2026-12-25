/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";

const ui = (name: string) => import(new URL("../core/ui/" + name + ".js", import.meta.url).href);
const { progressMarkup, watchPackageProgress } = await ui("package-progress");
const { confirmCommunityInstall, renderManageSlot } = await ui("official-plugins");
const { renderStore } = await ui("plugin-store");
const transfer = { id: "pet", name: "桌宠", action: "install", phase: "downloading",
  receivedBytes: 1024 ** 2, totalBytes: 4 * 1024 ** 2, bytesPerSecond: 4096 };

function consoleFixture() {
  const slots = [{ hidden: true, innerHTML: "" }, { hidden: true, innerHTML: "" }];
  const doc = Object.assign(new EventTarget(), {
    hidden: false,
    getElementById: () => null,
    querySelector: () => slots[0],
    querySelectorAll: () => slots,
  });
  const app = {
    state: { officialBusy: null as string | null },
    content: { ownerDocument: doc, querySelectorAll: () => [], querySelector: () => null },
    packageMonitor: undefined as undefined | { visit(): void; start(p: typeof transfer): void; finish(): void; dispose(): void },
  };
  return { app, doc, slots };
}

test("进度条只在有总量的下载阶段显示百分比，校验和回滚不显示旧速度", () => {
  const html = progressMarkup({ ...transfer, name: "<桌宠>" });
  assert.match(html, /正在下载 &lt;桌宠&gt;/);
  assert.match(html, /1\.0 MB \/ 4\.0 MB.*4\.0 KB\/s/);
  assert.match(html, /25%.*\s*<progress .*value="25"/);
  assert.doesNotMatch(progressMarkup({ ...transfer, totalBytes: 0 }), /%|value=|NaN/);
  for (const phase of ["verifying", "applying", "rollback"])
    assert.doesNotMatch(progressMarkup({ ...transfer, phase }), /%|MB|KB\/s/);
});

test("打开新标签页只取一次进度，多处同步，传输结束只刷新一次列表", async t => {
  const { app, doc, slots } = consoleFixture();
  let active: typeof transfer | null = transfer, reads = 0, paints = 0, finished = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, "/api/plugin-packages/progress");
    reads++;
    return Response.json({ active });
  });
  const mount = () => watchPackageProgress(app, () => paints++, () => {
    finished++;
    app.state.officialBusy = null;
  });
  t.after(() => app.packageMonitor?.dispose());
  mount();
  mount();
  await nextTurn();
  assert.equal(reads, 1);
  assert.equal(app.state.officialBusy, transfer.id);
  assert.ok(slots.every(slot => !slot.hidden && slot.innerHTML.includes("25%")));
  active = { ...transfer, receivedBytes: transfer.receivedBytes * 2 };
  mount();
  await nextTurn();
  assert.ok(slots.every(slot => slot.innerHTML.includes("50%")));
  assert.equal(paints, 1);
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(reads, 2);
  active = null;
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  await nextTurn();
  mount();
  await nextTurn();
  assert.equal(finished, 1);
  assert.equal(app.state.officialBusy, null);
  assert.ok(slots.every(slot => slot.hidden && !slot.innerHTML));
});

test("旧请求迟到、进度中断或尚未开始下载都不能提前解锁本页提交", async t => {
  const { app, slots } = consoleFixture();
  let complete!: (response: Response) => void;
  const old = new Promise<Response>(resolve => { complete = resolve; });
  let reads = 0, finished = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++reads === 1) return old;
    if (reads === 2) throw Error("网络波动");
    return Response.json({ active: null });
  });
  watchPackageProgress(app, () => {}, () => finished++);
  t.after(() => app.packageMonitor?.dispose());
  app.state.officialBusy = transfer.id;
  app.packageMonitor!.start(transfer);
  complete(Response.json({ active: { ...transfer, name: "旧任务", id: "other" } }));
  await nextTurn();
  app.packageMonitor!.visit();
  await nextTurn();
  assert.equal(reads, 3);
  assert.equal(finished, 0);
  assert.equal(app.state.officialBusy, transfer.id);
  assert.match(slots[0].innerHTML, /正在准备 桌宠/);
  app.packageMonitor!.finish();
  assert.ok(slots.every(slot => slot.hidden));
});

test("下载期间仍可浏览，安装、更新和卸载互斥，失败回滚后恢复操作", async t => {
  const { app } = consoleFixture();
  const item = (id: string) => ({ id, name: id, author: "作者", description: id, dependencies: [],
    repository: "https://github.com/example/" + id, installation: "https://github.com/example/" + id + "#install" });
  const pet = item("pet"), note = item("note");
  const plan = { ...pet, version: "1.0.0", planKey: "pet-plan", action: "install" };
  const state = Object.assign(app.state, {
    bundledStore: { official: [], community: [pet, note] }, communityPlugins: [plan], communityManaged: [note],
    status: { plugins: [{ ...note, version: "1.0.0" }] },
    pluginUpdates: [{ ...note, source: "community", runtimeId: note.id, installedVersion: "1.0.0",
      latestVersion: "1.1.0", url: note.repository + "/releases/tag/v1.1.0" }],
  });
  let submit!: () => Promise<void>, fail!: (response: Response) => void, posts = 0;
  const pending = new Promise<Response>(resolve => { fail = resolve; });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url === "/api/official-plugins") return Response.json({ plugins: [] });
    assert.equal(url, "/api/community-plugins/apply");
    posts++;
    return pending;
  });
  confirmCommunityInstall({ ...app, refreshStatus: async () => {}, dialog: (_title: string, _body: string, fn: typeof submit) => {
    submit = fn;
  } }, pet, plan, () => true);
  const result = submit();
  await assert.rejects(submit(), /另一个插件操作/);
  assert.equal(posts, 1);
  const detail = (storeDetail: string) => renderStore({ state: { ...state, storeDetail } });
  assert.match(detail(pet.id), /data-community-install="pet"[^>]*disabled/);
  assert.match(detail(note.id), /data-plugin-update="note"[^>]*disabled/);
  assert.match(renderManageSlot(state, note.id), /data-community-uninstall="note"[^>]*disabled/);
  fail(Response.json({ ok: false, error: "安装失败", rolledBack: ["恢复旧版本"] }));
  await assert.rejects(result, /安装失败[\s\S]*已撤回的改动[\s\S]*恢复旧版本/);
  assert.equal(state.officialBusy, null);
  assert.match(detail(note.id), /data-plugin-update="note"(?:(?!disabled)[^>])*>/);
});
