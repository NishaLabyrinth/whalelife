/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

const { renderPlugins } = await import(new URL("../core/ui/views.js", import.meta.url).href);
const { bindPluginHibernation } = await import(new URL("../core/ui/plugin-hibernation.js", import.meta.url).href);

function fixture() {
  const status = { plugins: [
    { id: "group", name: "工具", status: "active", console: { groupChildren: true } },
    { id: "group/child", name: "<图像>", status: "active" },
    { id: "old", status: "active" },
    { id: "off", status: "stopped" },
    { id: "host", status: "active", builtin: true },
  ] };
  const snapshot = {
    revision: "first", enabled: false, idleMinutes: 5, alwaysOn: ["removed", "off", "group"], idleMinutesByPlugin: {},
    plugins: [
      { id: "group", state: "running", eligible: true, rssBytes: 70.5 * 1024 ** 2, idleMinutes: 5, idleMode: "global", pluginIdleMinutes: null },
      { id: "group/child", state: "running", eligible: true, rssBytes: null, idleMinutes: 30, idleMode: "plugin", pluginIdleMinutes: 30 },
      { id: "old", state: "running", eligible: false, reason: "监听 <事件>", rssBytes: 1024 ** 2 },
      { id: "off", state: "inactive", eligible: false, rssBytes: null },
    ],
  };
  const memory = snapshot.plugins.map(p => ({ dataset: { pluginRss: p.id }, textContent: "" }));
  const badges = snapshot.plugins.slice(0, 3).map(p => ({ dataset: { pluginProcess: p.id }, textContent: "", className: "" }));
  const button = { hidden: false, disabled: true, innerHTML: "", textContent: "", onclick: (): void | Promise<void> => {} };
  const options = { disabled: false };
  const dialog = { body: "", submit: async (_form: FormData) => {} };
  const app = {
    state: { status },
    content: {
      button,
      querySelector(selector: string) { return selector === "#plugin-hibernation-open" ? this.button : null; },
      querySelectorAll(selector: string) { return selector === "[data-plugin-rss]" ? memory : selector === "[data-plugin-process]" ? badges : []; },
      ownerDocument: { getElementById: (id: string) => id === "plugin-hibernation-options" ? options : null },
    },
    dialog(_title: string, body: string, submit: typeof dialog.submit) { Object.assign(dialog, { body, submit }); },
    toast() {},
  };
  return { app, button, memory, badges, options, dialog, snapshot };
}

test("plugin management shows each process including grouped children, without polling or changing lifecycle controls", async t => {
  const { app, snapshot, button, memory, badges, dialog, options } = fixture();
  const before = structuredClone(app.state.status);
  const markup = renderPlugins(app);
  assert.match(markup, /id="plugin-hibernation-open"/);
  assert.deepEqual([...markup.matchAll(/data-plugin-rss="([^"]+)"/g)].map(m => m[1]), ["group", "group/child", "old", "off"]);
  assert.doesNotMatch(markup, /data-plugin-process="off"/);
  const calls: string[] = [];
  const payloads: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    calls.push(`${init.method || "GET"} ${path}`);
    if (init.method !== "POST") return Response.json(snapshot);
    assert.equal(options.disabled, true);
    payloads.push(JSON.parse(String(init.body)));
    return Response.json({ ...snapshot, revision: "next", enabled: true, idleMinutes: 1440, alwaysOn: ["removed", "off", "group/child"],
      plugins: [{ ...snapshot.plugins[0], state: "sleeping", rssBytes: null }, ...snapshot.plugins.slice(1)] });
  });
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  await bindPluginHibernation(app);
  t.mock.timers.tick(3_600_000);
  assert.deepEqual(calls, ["GET /api/plugin-hibernation"]);
  assert.deepEqual(memory.map(m => m.textContent), ["内存 70.5 MiB", "内存暂无数据", "内存 1.0 MiB", "内存 —"]);
  assert.match(button.innerHTML, /插件休眠 · 关/);
  button.onclick();
  assert.match(dialog.body, /name="idleMinutes" required value="5"/);
  assert.doesNotMatch(dialog.body, /name="enabled" checked|value="old"|value="off"|<图像>|<事件>/);
  assert.match(dialog.body, /value="group" checked/);
  assert.match(dialog.body, /&lt;图像&gt;/);
  assert.match(dialog.body, /监听 &lt;事件&gt;/);
  const draft = new FormData();
  draft.set("enabled", "on");
  draft.set("alwaysOn", "group/child");
  for (const invalid of ["", "0", "1.5", "1441"]) {
    draft.set("idleMinutes", invalid);
    await assert.rejects(dialog.submit(draft), /1–1440/);
  }
  draft.set("idleMinutes", "1440");
  await dialog.submit(draft);
  assert.equal(options.disabled, false);
  assert.deepEqual(calls, ["GET /api/plugin-hibernation", "POST /api/plugin-hibernation"]);
  assert.deepEqual(payloads, [{ revision: "first", enabled: true, idleMinutes: 1440, alwaysOn: ["removed", "off", "group/child"], idleMinutesByPlugin: {} }]);
  assert.equal(badges[0].textContent, "休眠中");
  assert.equal(memory[0].textContent, "内存已释放");
  assert.match(button.innerHTML, /插件休眠 · 开/);
  button.onclick();
  assert.match(dialog.body, /name="enabled" checked/);
  assert.match(dialog.body, /value="group\/child" checked/);
  assert.deepEqual(app.state.status, before);
  assert.equal(renderPlugins(app), markup);
});

test("navigation discards late reads and a revision conflict does not erase an open draft", async t => {
  const { app, button, badges, dialog, options, snapshot } = fixture();
  let release!: (response: Response) => void;
  let requests = 0;
  const payloads: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_path: string, init: RequestInit) => {
    if (init.method === "POST") {
      payloads.push(JSON.parse(String(init.body)));
      return Response.json({ error: "设置已变化" }, { status: 409 });
    }
    if (++requests === 1) return new Promise<Response>(resolve => { release = resolve; });
    return Response.json({ ...snapshot, revision: `r${requests}`, enabled: true, idleMinutes: requests,
      plugins: [{ ...snapshot.plugins[0], state: "waking" }, { ...snapshot.plugins[1], state: "sleeping-pending" }] });
  });
  const late = bindPluginHibernation(app);
  const current = app.content.button = { ...button };
  await bindPluginHibernation(app);
  release(Response.json(snapshot));
  await late;
  assert.equal(button.innerHTML, "");
  assert.equal(badges[0].textContent, "唤醒中");
  assert.equal(badges[1].textContent, "正在休眠");
  current.onclick();
  const before = dialog.body;
  await bindPluginHibernation(app);
  const draft = new FormData();
  draft.set("idleMinutes", "1");
  await assert.rejects(dialog.submit(draft), /设置已变化/);
  assert.deepEqual(payloads, [{ revision: "r2", enabled: false, idleMinutes: 1, alwaysOn: ["removed", "off"], idleMinutesByPlugin: {} }]);
  assert.equal(dialog.body, before);
  assert.equal(options.disabled, false);
  assert.equal(draft.get("idleMinutes"), "1");
});

test("a transient read failure can be retried and an older host leaves existing controls alone", async t => {
  const { app, button, snapshot, memory } = fixture();
  let status = 503;
  t.mock.method(globalThis, "fetch", async () => Response.json(snapshot, { status }));
  await bindPluginHibernation(app);
  assert.match(button.textContent, /重试/);
  status = 200;
  await button.onclick();
  assert.match(memory[0].textContent, /70\.5 MiB/);
  const legacy = fixture();
  status = 404;
  await bindPluginHibernation(legacy.app);
  assert.ok(legacy.button.hidden);
  assert.equal(legacy.memory[0].textContent, "");
  assert.match(renderPlugins(legacy.app), /data-plugin-id="group" data-plugin-action="stop"/);
});

test("可休眠插件每行给出三档闲置时间（跟随全局 / 出厂默认 / 自定义），自定义才生效并校验分钟", async t => {
  const { app, button, snapshot, dialog } = fixture();
  const payloads: any[] = [];
  t.mock.method(globalThis, "fetch", async (_path: string, init: RequestInit) => {
    if (init.method === "POST") { payloads.push(JSON.parse(String(init.body))); return Response.json(snapshot); }
    return Response.json(snapshot);
  });
  await bindPluginHibernation(app);
  button.onclick();
  assert.match(dialog.body, /name="idleMode:group/);
  assert.match(dialog.body, /name="idleMode:group\/child/);
  assert.match(dialog.body, /id="plugin-hibernation-search" placeholder="搜索插件名或 id"/);
  assert.match(dialog.body, /id="plugin-hibernation-nomatch" class="pref-description" hidden/);
  assert.match(dialog.body, /<option value="global"[^>]*>跟随全局<\/option>/);
  assert.match(dialog.body, /<option value="plugin"[^>]*>出厂默认<\/option>/);
  // group 没有出厂默认，不给这一项
  assert.doesNotMatch(dialog.body, /name="idleMode:group"[\s\S]*?出厂默认[\s\S]*?name="idleMode:group\/child"/);
  const draft = new FormData();
  draft.set("idleMinutes", "5");
  draft.set("idleMode:group", "custom");
  draft.set("idleMinutesFor:group", "45");
  draft.set("idleMode:group/child", "plugin");
  await dialog.submit(draft);
  assert.deepEqual(payloads.at(-1).idleMinutesByPlugin, { group: { mode: "custom", idleMinutes: 45 }, "group/child": { mode: "plugin" } });
  draft.set("idleMinutesFor:group", "0");
  await assert.rejects(dialog.submit(draft), /1–1440/);
  draft.set("idleMinutesFor:group", "45");
  draft.set("idleMode:group", "global");
  draft.delete("idleMode:group/child");
  await dialog.submit(draft);
  assert.deepEqual(payloads.at(-1).idleMinutesByPlugin, {});
});


test("选过出厂默认的插件暂时没有声明分钟时，保留这一档并在保存其他插件后仍生效", async t => {
  const { app, button, dialog, snapshot } = fixture();
  snapshot.idleMinutes = 12;
  snapshot.idleMinutesByPlugin = { group: { mode: "plugin" } };
  snapshot.plugins[0].pluginIdleMinutes = null;
  snapshot.plugins[0].idleMinutes = 12;
  snapshot.plugins[0].idleMode = "plugin";
  const payloads: any[] = [];
  t.mock.method(globalThis, "fetch", async (_path: string, init: RequestInit) => {
    if (init.method === "POST") payloads.push(JSON.parse(String(init.body)));
    return Response.json(snapshot);
  });
  await bindPluginHibernation(app);
  button.onclick();
  assert.match(dialog.body, /<option value="plugin" selected>出厂默认（暂用全局 12 分钟）<\/option>/);
  assert.match(dialog.body, /name="idleMode:group"[\s\S]*?value="12"/);
  // 只改别的插件：这一档仍提交，原偏好不被当成「跟随全局」删掉
  const draft = new FormData();
  draft.set("idleMinutes", "12");
  draft.set("idleMode:group", "plugin");
  draft.set("idleMode:group/child", "plugin");
  await dialog.submit(draft);
  assert.deepEqual(payloads.at(-1).idleMinutesByPlugin.group, { mode: "plugin" });
  // 用户明确改回跟随全局：不再留下旧偏好
  draft.set("idleMode:group", "global");
  await dialog.submit(draft);
  assert.equal(payloads.at(-1).idleMinutesByPlugin.group, undefined);
});


test("已保存的自定义分钟切走再切回仍留着；暂用全局的出厂默认跟着全局框显示", async t => {
  const { app, button, dialog, snapshot, options } = fixture();
  const fake = options as any;
  snapshot.idleMinutes = 12;
  snapshot.idleMinutesByPlugin = { group: { mode: "custom", idleMinutes: 17 }, "group/child": { mode: "plugin" } } as any;
  snapshot.plugins[0].pluginIdleMinutes = null;
  snapshot.plugins[0].idleMinutes = 17;
  snapshot.plugins[0].idleMode = "custom";
  snapshot.plugins[1].pluginIdleMinutes = null;
  snapshot.plugins[1].idleMinutes = 12;
  snapshot.plugins[1].idleMode = "plugin";
  const listen = (node: any) => {
    node.handlers = {};
    node.addEventListener = (type: string, fn: Function) => { (node.handlers[type] ??= []).push(fn); };
    node.fire = (type: string) => { for (const fn of node.handlers[type] ?? []) fn({}); };
    return node;
  };
  const control = (value: string) => listen({ value, disabled: false });
  const select = (id: string, value: string, def: string, pluginText?: string) => {
    const node = listen({ value, dataset: { hibernationMode: id, hibernationDefault: def }, options: [
      { value: "global", textContent: "跟随全局" },
      { value: "plugin", textContent: pluginText ?? "出厂默认" },
      { value: "custom", textContent: "自定义" },
    ] });
    return node;
  };
  const groupSelect = select("group", "custom", "");
  const childSelect = select("group/child", "plugin", "", "出厂默认（暂用全局 12 分钟）");
  const groupInput = control("17");
  const childInput = control("12");
  const globalInput = control("12");
  fake.querySelectorAll = (selector: string) => selector === "select[data-hibernation-mode]" ? [groupSelect, childSelect] : [];
  fake.querySelector = (selector: string) => {
    if (selector === "input[name=idleMinutes]") return globalInput;
    const match = /^input\[name="idleMinutesFor:(.+)"\]$/.exec(selector);
    if (match) return match[1] === "group" ? groupInput : match[1] === "group/child" ? childInput : null;
    return null;
  };
  t.mock.method(globalThis, "fetch", async () => Response.json(snapshot));
  await bindPluginHibernation(app);
  button.onclick();
  assert.match(dialog.body, /<option value="plugin" selected>出厂默认（暂用全局 12 分钟）<\/option>/);
  // 已保存的自定义 17：不改数字、切到跟随全局再切回来，仍是 17（不是被全局 12 顶掉的值）
  assert.equal(groupInput.value, "17");
  groupSelect.value = "global";
  groupSelect.fire("change");
  assert.equal(groupInput.value, "12");
  assert.equal(groupInput.disabled, true);
  groupSelect.value = "custom";
  groupSelect.fire("change");
  assert.equal(groupInput.value, "17");
  assert.equal(groupInput.disabled, false);
  // 暂用全局的那一档：全局改成 13，数字框和选项文字一起跟着走
  globalInput.value = "13";
  globalInput.fire("input");
  assert.equal(childInput.value, "13");
  assert.equal(groupInput.value, "17");
  assert.equal(childSelect.options[1].textContent, "出厂默认（暂用全局 13 分钟）");
});
