/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const views = await import(new URL("../core/ui/views.js", import.meta.url).href);
const source = await readFile(new URL("../core/ui/app.js", import.meta.url), "utf8");
const controller = source.slice(
  source.indexOf("class ConsoleApp {"),
  source.indexOf("const app = new ConsoleApp();"),
);
const { escapeHTML } = await import(new URL("../core/ui/api.js", import.meta.url).href);

function makeApp() {
  const calls: [string, any][] = [];
  const api = async (path: string, body?: any) => {
    calls.push([path, body]);
    return { ok: true };
  };
  const proto = runInNewContext(controller + "\nConsoleApp.prototype", {
    e: escapeHTML,
    api,
  });
  const app: any = Object.create(proto);
  app.state = {
    session: "s1",
    sessionName: "旧名称",
    sessions: [{ id: "s1", name: "旧名称" }],
    page: "chat",
  };
  const dialogs: any[][] = [];
  app.dialog = (...args: any[]) => {
    dialogs.push(args);
  };
  let renders = 0;
  app.render = () => {
    renders++;
  };
  const toasts: string[] = [];
  app.toast = (text: string) => {
    toasts.push(text);
  };
  return { app, calls, dialogs, toasts, renders: () => renders };
}

test("聊天页头有改名按钮，位于当前会话链接旁边", () => {
  const html = views.renderChat({
    state: {
      status: { personaName: "助手", persona: "p1" },
      config: {
        personas: [{ id: "p1" }],
        models: [{ id: "m1", name: "M" }],
        bindings: { chat: "m1" },
      },
      session: "s1",
      sessionName: "勘 · GitHub 仓库",
      sessionContext: null,
      chatDraft: "",
      chatConnected: true,
      chatBusy: false,
    },
  } as any);
  assert.match(html, /<button[^>]*id="rename-session"[^>]*>/);
  assert.match(html, /title="给这个会话改名"/);
  assert.match(html, /改名<\/button><a class="btn" href="#bindings">当前会话/);
});

test("bindChat 把改名按钮接到 app.renameSession", () => {
  const nodes: Record<string, any> = {
    "#chat-input": {},
    "#chat-form": {},
    "#rename-session": {},
  };
  const previous = (globalThis as any).document;
  (globalThis as any).document = { querySelector: (sel: string) => nodes[sel] ?? null };
  try {
    let called = 0;
    const app: any = {
      state: { chatDraft: "" },
      refreshSessionContext() {},
      renderMessages() {},
      bindImageComposer() {},
      renameSession() {
        called++;
      },
    };
    views.bindChat(app);
    assert.equal(typeof nodes["#rename-session"].onclick, "function");
    nodes["#rename-session"].onclick();
    assert.equal(called, 1);
  } finally {
    (globalThis as any).document = previous;
  }
});

test("renameSession 弹出改名对话框，提交后调接口并更新当前会话名", async () => {
  const { app, calls, dialogs, toasts, renders } = makeApp();
  await app.renameSession();
  assert.equal(dialogs.length, 1);
  const [title, body, submit, label] = dialogs[0];
  assert.equal(title, "会话改名");
  assert.equal(label, "保存名称");
  assert.match(body, /name="name"/);
  assert.match(body, /value="旧名称"/);
  assert.equal(typeof submit, "function");

  await submit(new Map([["name", "  新名字  "]]));
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ["/api/memory/session/rename", { id: "s1", name: "新名字" }],
  ]);
  assert.equal(app.state.sessionName, "新名字");
  assert.equal(app.state.sessions[0].name, "新名字");
  assert.equal(renders(), 1);
  assert.deepEqual(toasts, ["会话名称已保存"]);
});

test("renameSession 拒绝空白名称，不调接口也不改状态", async () => {
  const { app, calls, dialogs } = makeApp();
  await app.renameSession();
  const submit = dialogs[0][2];
  await assert.rejects(() => submit(new Map([["name", "   "]])), /名称不能为空/);
  assert.equal(calls.length, 0);
  assert.equal(app.state.sessionName, "旧名称");
});

test("没有当前会话时 renameSession 不动", async () => {
  const { app, dialogs } = makeApp();
  app.state.session = "";
  await app.renameSession();
  assert.equal(dialogs.length, 0);
});

test("保存期间切到别的会话：只改列表里的名字，不动当前会话的标题", async () => {
  const { app, dialogs } = makeApp();
  app.state.sessions.push({ id: "s2", name: "另一个会话" });
  await app.renameSession();
  const submit = dialogs[0][2];
  // 对话框开着的时候，用户把当前会话切到了 s2
  app.state.session = "s2";
  app.state.sessionName = "另一个会话";
  await submit(new Map([["name", "新名字"]]));
  assert.equal(app.state.sessions.find((x: any) => x.id === "s1").name, "新名字");
  assert.equal(app.state.sessionName, "另一个会话");
});
