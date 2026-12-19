/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const raw = readFileSync(new URL("../core/ui/app.js", import.meta.url), "utf8");
const source = raw.slice(raw.indexOf("const $ ="), raw.indexOf("const app = new ConsoleApp();"));
const image = { mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" };
const second = { mimeType: "image/png", dataUrl: "data:image/png;base64,BB==" };
type HistoryRow = { id?: string; type: string; role: string; text: string; external_message_id?: string };

function openPage(storage = new Map<string, string>(), options: { failWrites?: boolean; page?: (url: string) => unknown } = {}) {
  const sent: Record<string, unknown>[] = [];
  const nodes = new Map<string, FakeElement>();
  class FakeElement {
    id = "";
    value = "";
    disabled = false;
    textContent = "";
    innerHTML = "";
    onclick?: (event: unknown) => void;
    dataset: Record<string, string> = {};
    addEventListener() {}
    querySelectorAll() { return []; }
    contains() { return false; }
    querySelector() { return {}; }
    before(element: FakeElement) { nodes.set(element.id, element); }
    remove() { nodes.delete(this.id); }
  }
  for (const id of ["content", "extension-nav", "store-drawer", "dialog", "login-form", "login-password-eye",
    "password", "refresh", "menu-toggle", "sidebar-scrim", "chat-input", "send", "composer-images", "connection-state"]) {
    nodes.set(id, new FakeElement());
  }
  if (options.page) nodes.set("messages", new FakeElement());
  class FakeWebSocket {
    static OPEN = 1;
    readyState = FakeWebSocket.OPEN;
    send(payload: string) { sent.push(JSON.parse(payload)); }
  }
  const history: HistoryRow[] = [];
  const App = vm.runInNewContext(source + "\nConsoleApp", {
    pages: {},
    document: {
      getElementById: (id: string) => nodes.get(id) ?? null,
      querySelectorAll: () => [],
      addEventListener() {},
      createElement: () => new FakeElement(),
    },
    window: { addEventListener() {} },
    location: { origin: "http://localhost", hash: "" },
    localStorage: { getItem: () => null },
    sessionStorage: {
      getItem: (key: string) => storage.get(key),
      setItem: (key: string, value: string) => {
        if (options.failWrites) throw new Error("quota exceeded");
        storage.set(key, value);
      },
    },
    TextEncoder,
    WebSocket: FakeWebSocket,
    api: async (url: string) => url === "/api/session/list"
      ? { items: [{ id: "A", name: "A" }] }
      : options.page ? options.page(url) : { items: history, positions: [], start: 0 },
    e: String,
    icon: () => "",
  });
  const app = new App();
  app.state.session = "A";
  app.state.config = { personas: [], models: [{ id: "m", enabled: true }], bindings: { chat: "m" } };
  app.state.status = { persona: "p" };
  app.renderMessages = () => {};
  app.toast = () => {};
  app.connect("chat");
  const input = nodes.get("chat-input")!;
  return { app, input, sent, nodes, history };
}

function disconnectWithImage(page: ReturnType<typeof openPage>, text = "", pic = image) {
  const { app, input } = page;
  input.value = text;
  app.state.pendingImages.push(pic);
  app.sendMessage();
  app.chatWS.onclose();
}

function rounds(app: { state: { pendingAttachmentsBySession: Record<string, unknown[]> } }, session = "A") {
  return (app.state.pendingAttachmentsBySession[session] || []) as {
    text: string; images: typeof image[]; at: number; clientId: string | null; imagesDegraded?: boolean;
  }[];
}

test("a disconnected image stays out of later text sends until explicitly restored", () => {
  const page = openPage();
  disconnectWithImage(page);
  const { app, input, sent, nodes } = page;
  assert.equal(rounds(app)[0].images[0], image);
  assert.equal(app.composerImages().length, 0);

  app.connect("chat");
  input.value = "纯文字";
  app.sendMessage();
  assert.equal(sent[1].text, "纯文字");
  assert.equal(Object.hasOwn(sent[1], "images"), false);
  assert.notEqual(sent[0].clientMessageId, sent[1].clientMessageId);
  app.chatWS.onmessage({ data: JSON.stringify({ type: "done", clientMessageId: sent[1].clientMessageId }) });
  // 后面那轮纯文字成功，不该清掉前面那轮没确认的图
  assert.equal(rounds(app)[0].images[0], image);

  app.restorePendingRound("A", app.pendingRoundKey(rounds(app)[0], 0));
  assert.equal(app.composerImages()[0], image);
  assert.equal(app.state.pendingAttachmentsBySession.A, undefined);
  assert.equal(nodes.has("pending-attachments"), false);
});

test("a full refresh recovers an unsaved image and confirms it only when its ID appears in history", async () => {
  const storage = new Map<string, string>();
  const first = openPage(storage);
  first.history.push({ id: "m1", type: "message", role: "user", text: "" });
  await first.app.syncSession({ id: "A" }, { adopt: true });
  disconnectWithImage(first);
  const clientId = String(first.sent[0].clientMessageId);
  assert.match(clientId, /^web_[A-Za-z0-9_-]{4,40}$/);
  assert.equal(rounds(first.app)[0].clientId, clientId);

  const { app, nodes, history } = openPage(storage);
  history.push({ id: "m1", type: "message", role: "user", text: "" });
  history.push(...Array.from({ length: 8 }, (_, i) => ({ id: "r" + i, type: "message", role: "assistant", text: "回复" })));

  await app.syncSession({ id: "A" }, { adopt: true });
  assert.equal(rounds(app)[0].images[0].dataUrl, image.dataUrl);
  assert.equal(rounds(app)[0].images[0].mimeType, image.mimeType);
  assert.equal(app.composerImages().length, 0);
  assert.equal(nodes.has("pending-attachments"), true);

  history.push({ id: "m2", type: "message", role: "user", text: "", external_message_id: "web_other" });
  await app.syncSession({ id: "A" }, { adopt: true });
  assert.equal(rounds(app)[0].clientId, clientId);

  history.push({ id: "m3", type: "message", role: "user", text: "[[img:upload.png]]", external_message_id: clientId });
  await app.syncSession({ id: "A" }, { adopt: true });
  assert.equal(app.state.pendingAttachmentsBySession.A, undefined);
  assert.equal(nodes.has("pending-attachments"), false);
  assert.equal(openPage(storage).app.state.pendingAttachmentsBySession.A, undefined);
});

const delivered = {
  id: "original", type: "message", role: "user", text: "同一段配文",
  origin: { channel: "web" }, external_message_id: "web_previous",
};
const pending = (clientId: string | null) => ({ clientId, images: [image], text: delivered.text, at: 123 });
const pageOf = (items: unknown[], start: number, total = 41) => ({
  items, start, end: start + items.length, total, hasMore: start > 0,
  positions: items.map((_, i) => start + i),
});
const latest = (start = 1) => pageOf(Array.from({ length: 40 }, (_, i) => ({
  ...delivered, id: "recent" + i, external_message_id: "web_recent" + i,
})), start, start + 40);

test("paging to a delivered image clears its banner and stored round without resending or losing history", async () => {
  const storage = new Map([["pending-attachments", JSON.stringify({ A: [pending("web_previous")] })]]);
  const reads: string[] = [];
  const { app, nodes, sent } = openPage(storage, { page(url) {
    reads.push(url);
    return url.includes("&before=") ? pageOf([delivered], 0) : latest();
  } });
  await app.syncSession({ id: "A" }, { adopt: true });
  assert.equal(nodes.has("pending-attachments"), true);
  assert.equal(app.state.messages.length, 40);
  const box = Object.assign(nodes.get("messages")!, { scrollHeight: 800, scrollTop: 20, clientHeight: 200 });
  app.renderMessages = () => { box.scrollHeight += 60; };
  await app.loadOlder();
  assert.deepEqual(reads, ["/api/session?id=A&limit=40", "/api/session?id=A&before=1&limit=40"]);
  assert.equal(app.state.messages.length, 41);
  assert.equal(app.state.messages[0].id, delivered.id);
  assert.equal(box.scrollTop, 80);
  assert.equal(rounds(app).length, 0);
  assert.equal(nodes.has("pending-attachments"), false);
  assert.deepEqual(JSON.parse(storage.get("pending-attachments")!), {});
  const refreshed = openPage(storage, { page: () => latest() });
  await refreshed.app.syncSession({ id: "A" }, { adopt: true });
  assert.equal(refreshed.nodes.has("pending-attachments"), false);
  assert.equal(sent.length + refreshed.sent.length, 0);
});

test("older pages only confirm matching web user messages in the current session", async () => {
  const other = pending("web_notyet"), legacy = pending(null);
  const a = pending("web_previous"), b = pending("web_second");
  const storage = new Map([["pending-attachments", JSON.stringify({ A: [a, other, legacy, b], B: [a] })]]);
  const invalid = { ...delivered, external_message_id: other.clientId };
  const items = [delivered, { ...delivered, external_message_id: b.clientId },
    { ...invalid, role: "assistant" }, { ...invalid, type: "channel_receipt" },
    { ...invalid, channel: "qq" }, { ...invalid, origin: { channel: "qq" } },
    { ...invalid, session: "B" }, { ...invalid, external_message_id: undefined }];
  const { app, nodes, sent } = openPage(storage, {
    page: url => url.includes("&before=") ? pageOf(items, 0, items.length + 40) : latest(items.length),
  });
  await app.syncSession({ id: "A" }, { adopt: true });
  await app.loadOlder();
  assert.deepEqual(JSON.parse(storage.get("pending-attachments")!), { A: [other, legacy], B: [a] });
  const banner = nodes.get("pending-attachments")!.innerHTML;
  assert.match(banner, /data-pending-round="web_notyet"/);
  assert.equal((banner.match(/data-pending-round=/g) || []).length, 2);
  assert.doesNotMatch(banner, /web_previous|web_second/);
  assert.equal(sent.length, 0);
});

test("a late page after switching sessions cannot clear either session's pending image", async () => {
  const a = pending("web_previous");
  const original = JSON.stringify({ A: [a], B: [a] });
  const storage = new Map([["pending-attachments", original]]);
  let release!: () => void;
  const older = new Promise(resolve => { release = () => resolve(pageOf([delivered], 0)); });
  const { app, nodes } = openPage(storage, { page: url => url.includes("&before=") ? older : latest() });
  await app.syncSession({ id: "A" }, { adopt: true });
  const loading = app.loadOlder();
  assert.equal(app.loadingOlder, true);
  await app.syncSession({ id: "B" }, { adopt: true });
  release();
  await loading;
  assert.equal(app.state.session, "B");
  assert.equal(app.state.messages.length, 40);
  assert.equal(rounds(app, "A").length, 1);
  assert.equal(rounds(app, "B").length, 1);
  assert.equal(storage.get("pending-attachments"), original);
  assert.equal(nodes.has("pending-attachments"), true);
});

test("an older lookalike message in history does not confirm a new image send", async () => {
  const storage = new Map<string, string>();
  const first = openPage(storage);
  first.history.push({ id: "old-1", type: "message", role: "user", text: "看一下" });
  first.history.push({ id: "old-2", type: "message", role: "assistant", text: "好" });
  const { app, input } = first;
  input.value = "看一下";
  app.state.pendingImages.push(image);
  app.sendMessage();
  app.chatWS.onclose();

  const { app: reloaded, nodes, history } = openPage(storage);
  history.push({ id: "old-1", type: "message", role: "user", text: "看一下" });
  history.push({ id: "old-2", type: "message", role: "assistant", text: "好" });

  await reloaded.syncSession({ id: "A" }, { adopt: true });
  // 历史里那条「看一下」是上一次的，不能当成这次送到了
  assert.equal(rounds(reloaded)[0].images[0].dataUrl, image.dataUrl);
  assert.equal(nodes.has("pending-attachments"), true);
});

test("restoring into an empty composer brings back the image and its caption", () => {
  const page = openPage();
  disconnectWithImage(page, "原配文");
  page.input.value = "  ";
  page.app.restorePendingRound("A", rounds(page.app)[0].clientId);
  assert.equal(page.input.value, "原配文");
  assert.equal(page.app.state.chatDraft, "原配文");
  assert.equal(page.app.composerImages()[0], image);
  assert.equal(rounds(page.app).length, 0);
});

test("restoring into a composer with a draft appends the caption", () => {
  const page = openPage();
  disconnectWithImage(page, "原配文");
  const toasts: string[] = [];
  page.app.toast = (message: string) => { toasts.push(message); };
  page.input.value = "正在写的文字";
  page.app.restorePendingRound("A", rounds(page.app)[0].clientId);
  assert.equal(page.input.value, "正在写的文字\n原配文");
  assert.equal(page.app.composerImages()[0], image);
  assert.match(toasts.at(-1)!, /原配文已追加/);
});

test("restoring pending images keeps the ones that do not fit and their caption", () => {
  const { app, input } = openPage();
  app.state.pendingAttachmentsBySession.A = [{ text: "x", images: [image, second], at: Date.now(), clientId: "web_round1" }];
  for (let i = 0; i < 3; i += 1)
    app.state.pendingImages.push({ mimeType: "image/png", dataUrl: "data:image/png;base64,CC" + i + "==" });

  app.renderPendingAttachments();
  app.restorePendingRound("A", "web_round1");
  // 四个位置只剩一个：恢复第一张，第二张必须还留着
  assert.equal(app.state.pendingImages.at(-1)!.dataUrl, image.dataUrl);
  assert.equal(rounds(app)[0].images.length, 1);
  assert.equal(rounds(app)[0].images[0].dataUrl, second.dataUrl);
  assert.equal(rounds(app)[0].text, "x");
  assert.equal(input.value, "");

  app.state.pendingImages = [];
  app.restorePendingRound("A", "web_round1");
  assert.equal(app.state.pendingAttachmentsBySession.A, undefined);
  assert.equal(app.composerImages().length, 1);
  assert.equal(input.value, "x");
});

test("combined overflow drops only the latest round's stored images", () => {
  const storage = new Map<string, string>();
  const page = openPage(storage);
  const large = { ...second, dataUrl: second.dataUrl + "A".repeat(4 * 1024 * 1024 - 1024) };
  disconnectWithImage(page, "第一轮", { ...image, dataUrl: image.dataUrl + "A".repeat(2048) });
  const old = rounds(page.app)[0];
  const oldSaved = JSON.parse(storage.get("pending-attachments")!).A[0];
  assert.equal(oldSaved.text, "第一轮");
  assert.equal(oldSaved.images[0].dataUrl, old.images[0].dataUrl);
  page.app.connect("chat");
  disconnectWithImage(page, "第二轮", large);

  const latest = rounds(page.app)[1];
  assert.equal(latest.images[0], large);
  const stored = storage.get("pending-attachments")!;
  assert.ok(Buffer.byteLength(stored) <= 4 * 1024 * 1024);
  assert.deepEqual(JSON.parse(stored).A, [
    oldSaved,
    { text: "第二轮", images: [], at: latest.at, clientId: latest.clientId, imagesDegraded: true },
  ]);
  assert.equal(old.imagesDegraded, undefined);
});

test("a degraded round warns before refresh and still offers restore or discard after refresh", () => {
  const storage = new Map<string, string>();
  const page = openPage(storage);
  const large = { ...image, dataUrl: image.dataUrl + "A".repeat(4 * 1024 * 1024) };
  disconnectWithImage(page, "只保存配文", large);
  const round = rounds(page.app)[0];
  assert.equal(round.imagesDegraded, true);
  assert.match(page.nodes.get("pending-attachments")!.innerHTML, /图只在当前页面有效，刷新后无法恢复/);
  assert.doesNotMatch(page.nodes.get("pending-attachments")!.innerHTML, /已保存/);

  const refreshed = openPage(storage);
  refreshed.app.renderPendingAttachments();
  const banner = refreshed.nodes.get("pending-attachments")!.innerHTML;
  assert.match(banner, /还剩一段配文可恢复/);
  assert.match(banner, /图未能保存，刷新后无法恢复/);
  assert.match(banner, /data-pending-action="discard"/);
  assert.equal(rounds(refreshed.app)[0].imagesDegraded, true);
  refreshed.app.restorePendingRound("A", round.clientId);
  assert.equal(refreshed.input.value, "只保存配文");
  assert.equal(rounds(refreshed.app).length, 0);
});

test("an error keeps attachments explicit and a storage overflow keeps the notice after refresh", () => {
  const storage = new Map<string, string>();
  const { app } = openPage(storage);
  const largeImage = { ...image, dataUrl: image.dataUrl + "A".repeat(4 * 1024 * 1024) };
  app.state.pendingImages.push(largeImage);
  app.sendMessage();
  app.chatWS.onmessage({ data: JSON.stringify({ type: "error", entered: false, error: "失败" }) });
  assert.equal(rounds(app)[0].images[0], largeImage);
  assert.equal(app.composerImages().length, 0);

  const refreshed = openPage(storage);
  refreshed.app.renderPendingImages();
  // 超限只丢图，不丢这条记录：横幅还在，只是没有缩略图
  assert.equal(rounds(refreshed.app)[0].images.length, 0);
  assert.equal(refreshed.nodes.has("pending-attachments"), true);
  assert.match(refreshed.nodes.get("pending-attachments")!.innerHTML, /附件没确认/);
  // 图没了也得留「丢弃」，不然这条横幅永远清不掉
  assert.match(refreshed.nodes.get("pending-attachments")!.innerHTML, /data-pending-action="discard"/);
});

test("a message from another channel in the same session does not confirm an image send", async () => {
  const storage = new Map<string, string>();
  const first = openPage(storage);
  disconnectWithImage(first);
  const clientId = String(first.sent[0].clientMessageId);

  const { app, nodes, history } = openPage(storage);
  // 网页这张图没送达；同一会话里另一个入口（QQ 或别的网页窗口）发来一句普通文字，不带 clientId
  history.push({ id: "q1", type: "message", role: "user", text: "在吗" });
  history.push({ id: "q2", type: "message", role: "assistant", text: "在" });
  await app.syncSession({ id: "A" }, { adopt: true });
  // 会话里多了一条用户消息，但证明不了这张图送到了，待确认必须留着
  assert.equal(rounds(app)[0].clientId, clientId);
  assert.equal(nodes.has("pending-attachments"), true);
});

test("a pending record from before the client id era waits for the user instead of matching text", async () => {
  const storage = new Map<string, string>();
  storage.set("pending-attachments", JSON.stringify({
    A: { text: "看一下", images: [image], at: Date.now(), anchorId: "m1" },
  }));
  const { app, nodes, history } = openPage(storage);
  history.push({ id: "m1", type: "message", role: "user", text: "看一下" });
  history.push({ id: "m2", type: "message", role: "user", text: "看一下" });
  await app.syncSession({ id: "A" }, { adopt: true });
  // 老记录没有 clientId，历史里再有同样的话也不认，留给用户自己点恢复或丢弃
  assert.equal(rounds(app)[0].images[0].dataUrl, image.dataUrl);
  assert.equal(nodes.has("pending-attachments"), true);
});

test("two failed image sends in one session keep both rounds", () => {
  const page = openPage();
  const { app, input, nodes } = page;
  // 第一轮带图，断线
  disconnectWithImage(page, "第一轮");
  const firstId = rounds(app)[0].clientId;
  // 第二轮也带图，也断了
  app.connect("chat");
  input.value = "第二轮";
  app.state.pendingImages.push(second);
  app.sendMessage();
  app.chatWS.onclose();

  const list = rounds(app);
  assert.equal(list.length, 2);
  assert.equal(list[0].images[0], image);
  assert.equal(list[1].images[0], second);
  // 第二轮不能盖掉第一轮
  assert.notEqual(list[0].clientId, list[1].clientId);

  app.renderPendingAttachments();
  assert.equal(nodes.has("pending-attachments"), true);
  assert.equal((nodes.get("pending-attachments")!.innerHTML.match(/data-pending-round=/g) || []).length, 2);

  // 恢复第一轮：第二轮必须还在
  app.restorePendingRound("A", String(firstId));
  assert.equal(app.composerImages().length, 1);
  const left = rounds(app);
  assert.equal(left.length, 1);
  assert.equal(left[0].images[0], second);
});

test("the same round reported twice stays a single record", () => {
  const page = openPage();
  const { app } = page;
  disconnectWithImage(page, "同一轮");
  const clientId = rounds(app)[0].clientId;
  // 同一轮先 error 再 onclose，两条回调都记一次
  app.rememberPendingAttachments({ session: "A", text: "同一轮", images: [image], clientId });
  const list = rounds(app);
  assert.equal(list.length, 1);
  assert.equal(list[0].clientId, clientId);
});

test("only the round whose ID shows up in history is cleared", async () => {
  const storage = new Map<string, string>();
  const first = openPage(storage);
  disconnectWithImage(first, "第一轮");
  const firstId = String(rounds(first.app)[0].clientId);
  first.app.connect("chat");
  first.input.value = "第二轮";
  first.app.state.pendingImages.push(second);
  first.app.sendMessage();
  first.app.chatWS.onclose();
  const secondId = String(rounds(first.app)[1].clientId);
  assert.notEqual(firstId, secondId);

  const { app, history } = openPage(storage);
  history.push({ id: "u1", type: "message", role: "user", text: "第一轮", external_message_id: firstId });
  await app.syncSession({ id: "A" }, { adopt: true });
  // 第一轮落库了，第二轮还在
  const left = rounds(app);
  assert.equal(left.length, 1);
  assert.equal(left[0].clientId, secondId);
  // 跨页面读回来是序列化过的，比内容不比对象
  assert.equal(left[0].images[0].dataUrl, second.dataUrl);
});

test("a malformed client id read back from storage is normalised to null", () => {
  const storage = new Map<string, string>();
  storage.set("pending-attachments", JSON.stringify({
    A: [
      { text: "甲", images: [image], at: Date.now(), clientId: "idx0" },
      { text: "乙", images: [second], at: Date.now(), clientId: 12345 },
      { text: "丙", images: [image], at: Date.now(), clientId: "web_round1" },
    ],
  }));
  const { app, nodes } = openPage(storage);
  const list = rounds(app);
  assert.equal(list.length, 3);
  // 畸形或非字符串的 id 不能当成真 id，统一清成「没有 id」，留给用户处理
  assert.equal(list[0].clientId, null);
  assert.equal(list[1].clientId, null);
  assert.equal(list[2].clientId, "web_round1");
  app.renderPendingAttachments();
  const keys = [...nodes.get("pending-attachments")!.innerHTML.matchAll(/data-pending-round="([^"]+)"/g)]
    .map((m) => m[1]);
  assert.equal(keys.length, 3);
  // 两条没有 id 的轮次各占一个键，不会互相踩
  assert.equal(new Set(keys).size, 3);
});

test("a sixth pending round is refused before sending instead of dropping the oldest", () => {
  const { app, input, sent } = openPage();
  const toasts: string[] = [];
  app.toast = (text: string) => { toasts.push(text); };
  app.state.pendingAttachmentsBySession.A = Array.from({ length: 5 }, (_, i) => ({
    text: "第" + i + "轮", images: [image], at: Date.now(), clientId: "web_round" + i,
  }));
  app.connect("chat");
  input.value = "第六轮";
  app.state.pendingImages.push(second);
  app.sendMessage();
  // 发都不发，别把最早的静默挤掉
  assert.equal(sent.length, 0);
  assert.match(toasts.at(-1)!, /已有 5 轮附件待确认/);
  assert.equal(rounds(app).length, 5);
  assert.equal(rounds(app)[0].images[0], image);
});

test("a storage that refuses both writes surfaces a warning instead of silence", () => {
  const { app, nodes } = openPage(new Map(), { failWrites: true });
  app.rememberPendingAttachments({ session: "A", text: "存不下", images: [image], clientId: "web_round9" });
  assert.equal(app.pendingAttachmentsSaveFailed, true);
  app.renderPendingAttachments();
  assert.match(nodes.get("pending-attachments")!.innerHTML, /待确认附件未能保存/);
});
