import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const load = () => import(new URL("../core/turn-input.ts", import.meta.url).href);
const webSource = () => readFile(new URL("../core/web.ts", import.meta.url), "utf8");
const appSource = () => readFile(new URL("../core/ui/app.js", import.meta.url), "utf8");

const msg = (id: string, text = "补充一条") => ({
  messageId: id,
  text,
  receivedAt: "2026-11-23T00:00:00.000Z",
  timezone: "Asia/Shanghai",
});

test("补充在接收时就落盘，不必等到消费方 take", async () => {
  const { TurnInput } = await load();
  const saved: string[] = [];
  const input = new TurnInput(msg("seed", "开场"), new AbortController().signal);
  input.setPersister(async (message: { text: string }) => { saved.push(message.text); });
  const result = await input.append(msg("a", "排队时的补充"));
  assert.equal(result.status, "accepted");
  // 还没 take，但已经写下去了：模型报错或取消也不会丢
  assert.deepEqual(saved, ["排队时的补充"]);
  assert.equal(input.persisted("a"), true);
  assert.deepEqual((await input.take()).map((m: { text: string }) => m.text), ["排队时的补充"]);
});

test("排队中的轮次还没有 persister，消费方得自己补写", async () => {
  const { TurnInput } = await load();
  const input = new TurnInput(msg("seed", "开场"), new AbortController().signal);
  assert.equal((await input.append(msg("b"))).status, "accepted");
  assert.equal(input.persisted("b"), false);
});

test("渠道按回执接收，由会话消费后写入历史", async () => {
  const { TurnInput } = await load();
  const order: string[] = [];
  const input = new TurnInput(msg("seed", "开场"), new AbortController().signal);
  input.setPersister(async () => { order.push("row"); });
  await input.append(msg("ok"), async () => { order.push("receipt"); });
  assert.deepEqual(order, ["receipt"]);
  assert.equal(input.persisted("ok"), false);
  assert.equal((await input.take())[0].messageId, "ok");

  const rejected = new TurnInput(msg("seed2", "开场"), new AbortController().signal);
  const second: string[] = [];
  rejected.setPersister(async () => { second.push("row"); });
  await assert.rejects(() => rejected.append(msg("bad"), async () => { throw Error("此消息已经属于其他轮次"); }));
  assert.deepEqual(second, []);
  assert.equal(rejected.persisted("bad"), false);
});

test("被丢弃的那段回复会通知界面撤掉", async () => {
  const { TurnInput } = await load();
  const input = new TurnInput(msg("seed", "开场"), new AbortController().signal);
  let resets = 0;
  input.setResetHandler(() => { resets++; });
  input.notifyReset();
  assert.equal(resets, 1);
});

test("Web 在会话挂上持久化以后才接收新补充，封口后不再属于排队", async () => {
  const { TurnInput } = await load();
  const input = new TurnInput(msg("seed", "开场"), new AbortController().signal);
  // 还没轮到它跑：persister 没挂上，收下就等于答应了一件做不到的事
  assert.equal(input.waitingForSession, true);
  input.setPersister(async () => {});
  assert.equal(input.waitingForSession, false);
  input.closeInput();
  assert.equal(input.waitingForSession, false);
});

test("同一 messageId 重送只写一行", async () => {
  const { TurnInput } = await load();
  const rows: string[] = [];
  const input = new TurnInput(msg("seed", "开场"), new AbortController().signal);
  input.setPersister(async (message: { text: string }) => { rows.push(message.text); });
  const first = await input.append(msg("same", "同一句"));
  const second = await input.append(msg("same", "同一句"));
  assert.equal(first.status, "accepted");
  assert.equal(second.status, "duplicate");
  assert.deepEqual(rows, ["同一句"]);
  await assert.rejects(() => input.append(msg("same", "换了正文")), /同一消息ID对应了不同正文/);
});

test("信箱按轮登记，不按会话：同一会话的两轮各有各的 turn id", async () => {
  const source = await webSource();
  // 开轮时登记 turn id 并告诉前端
  // 开轮时生成并登记 turn id；不锚定 const，变量作用域随外层 try 变过。
  assert.match(source, /turnId = "t_" \+ randomBytes\(8\)\.toString\("hex"\);/);
  assert.match(source, /webInboxes\.set\(turnId, inbox\);/);
  assert.match(source, /send\(\{ type: "started", turn: turnId \}\);/);
  // 补充只认自己那一轮的 id，不再退回「本会话当前轮」
  assert.match(source, /const turnId = typeof data\.turn === "string" && data\.turn \? data\.turn : "";/);
  assert.doesNotMatch(source, /webInboxes\.get\(String\(data\.session/);
  // 排队中的轮次直接回 closed，并把原文带回去恢复草稿
  assert.match(source, /if \(inbox\.waitingForSession\) \{/);
  assert.match(source, /status: "closed", messageId, text, reason: "queued"/);
  // 收尾按 turn 清
  assert.match(source, /webInboxes\.delete\(turnId\);/);
});

test("前端带稳定 messageId，并按它把没进去的补充放回输入框", async () => {
  const source = await appSource();
  assert.match(source, /this\.turn = typeof data\.turn === "string" \? data\.turn : null;/);
  assert.match(source, /text, messageId \}\)/);
  assert.match(source, /const messageId = "nudge_" \+ Date\.now\(\)\.toString\(36\)/);
  assert.match(source, /if \(data\.type === "reset"\)/);
});

test("「未送达」条和消息容器是同一个节点时不动手", async () => {
  const source = await appSource();
  assert.match(source, /if \(!bar \|\| bar === \$\("messages"\)\) return;/);
});


async function chatPage(storage = new Map<string, string>()) {
  const source = await appSource();
  const proto = source.slice(source.indexOf("class ConsoleApp {"), source.indexOf("const app = new ConsoleApp();"));
  const nodes: Record<string, any> = {
    "chat-input": { value: "", focus() {} }, send: { disabled: false },
    "nudge-unsent": { dataset: {}, addEventListener(_: string, callback: Function) { this.click = callback; } },
    messages: { scrollTop: 0, scrollHeight: 0 },
  };
  const history: any[] = [];
  class Socket {
    static OPEN = 1; readyState = 1; sent: any[] = [];
    send(frame: string) { this.sent.push(JSON.parse(frame)); }
  }
  const app = Object.create(runInNewContext(proto + "\nConsoleApp.prototype", {
    WebSocket: Socket, location: { origin: "http://localhost" }, $: (id: string) => nodes[id],
    localStorage: {}, sessionStorage: {
      getItem: (key: string) => storage.get(key),
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    api: async (url: string) => url === "/api/session/list" ? { items: [] }
      : { items: history, positions: [], start: 0, total: history.length },
    e: String, SESSION_PAGE: 40,
  }));
  Object.assign(app, { state: { messages: [], page: "chat", session: "s", status: {}, chatBusy: true }, turn: "t",
    sessionSync: 0, nudges: app.readNudges(), syncCount: 0, syncView() { this.syncCount++; },
    toast() {}, renderMessages() { app.renderUnsentNudges(); }, updateChatControls() {}, updateConnection() {},
    savedView() {}, saveChatView() {}, renderPendingImages() {}, setScrollTop() {} });
  app.connect("chat");
  const send = (text: string) => { nodes["chat-input"].value = text; app.sendMessage(); return app.chatWS.sent.at(-1); };
  const emit = (data: any) => app.chatWS.onmessage({ data: JSON.stringify(data) });
  const open = async (id: string) => {
    await app.syncSession({ id }, { adopt: true });
    nodes["chat-input"].value = app.state.chatDraft || "";
    app.renderMessages();
  };
  const bar = nodes["nudge-unsent"];
  const click = (action: "resend" | "drop", id: string) => bar.click({ target: {
    closest: (selector: string) => selector === "[data-nudge-" + action + "]"
      ? { dataset: { [action === "resend" ? "nudgeResend" : "nudgeDrop"]: id } } : null,
  } });
  return { app, nodes, send, emit, open, history, bar, click, input: nodes["chat-input"] };
}

test("out-of-order or late rejections recover the exact supplement even with a newer draft", async () => {
  const { app, nodes, send, emit } = await chatPage();
  const first = send("same text"), second = send("same text");
  nodes["chat-input"].value = "new draft";
  emit({ type: "append", status: "full", messageId: first.messageId });
  assert.equal(nodes["chat-input"].value, "new draft");
  assert.equal(app.unsentNudges?.[0]?.text, "same text");
  assert.equal(app.state.messages.length, 1);
  assert.equal(app.state.messages[0].nudgeId, "n_" + second.messageId);

  emit({ type: "done" });
  delete nodes["chat-input"]; app.state.page = "overview";
  emit({ type: "append", status: "closed", text: "same text", messageId: second.messageId });
  assert.equal(app.state.messages.length, 0);
  assert.equal(app.unsentNudges.length, 2);
  assert.equal(app.unsentNudges[1].messageId, second.messageId);
});

test("只有原轮明确拒收才回填空框，重复、陌生和缺少 ID 的回执都不回填", async () => {
  const { app, send, emit, input, bar } = await chatPage();
  const { messageId } = send("原文");
  assert.match(messageId, /^nudge_[a-z0-9]{12,32}$/);
  assert.equal(app.chatWS.sent[0].session, "s");
  assert.equal(app.chatWS.sent[0].turn, "t");
  const decline = (id?: string) => emit({ type: "append", status: "closed", text: "回执中的文本", messageId: id });
  decline(); decline("unrelated");
  assert.equal(input.value, "");
  assert.equal(app.state.messages.length, 1);
  decline(messageId);
  assert.equal(input.value, "原文");
  assert.equal(app.state.chatDraft, "原文");
  assert.equal(app.state.messages.length, 0);
  input.value = "";
  decline(messageId);
  assert.equal(input.value, "");
  assert.equal(bar.hidden, true);
});

test("A 已结束后拒收回执晚到，只供 A 取回。B 的空框、草稿和待处理项保持独立", async () => {
  const { app, send, emit, input, open, bar, click } = await chatPage();
  const first = send("A 的第一句"), second = send("A 的第二句");
  emit({ type: "done" });
  await open("B");
  emit({ type: "append", status: "closed", messageId: first.messageId, text: first.text });
  assert.equal(input.value, "");
  assert.equal(app.state.chatDraft, "");
  input.value = "B 的草稿";
  emit({ type: "append", status: "full", messageId: second.messageId, text: second.text });
  assert.equal(input.value, "B 的草稿");
  assert.equal(bar.hidden, true);
  app.state.chatBusy = true;
  const other = send("B 的补充");
  emit({ type: "done" });
  click("drop", first.messageId);
  assert.equal(app.unsentNudges[0].messageId, other.messageId);
  await open("s");
  assert.equal(app.unsentNudges.length, 2);
  assert.match(bar.innerHTML, /未送达/);
  assert.doesNotMatch(bar.innerHTML, /B 的补充/);
  input.value = "新的草稿";
  click("resend", second.messageId);
  assert.equal(input.value, "新的草稿");
  assert.equal(app.unsentNudges.length, 2);
  input.value = "";
  click("resend", second.messageId);
  assert.equal(input.value, "A 的第二句");
  assert.equal(app.unsentNudges[0].text, "A 的第一句");
  click("drop", first.messageId);
  assert.equal(bar.hidden, true);
  assert.equal(app.chatWS.sent.length, 3);
});

test("跨窗口跟随会话后，自动回填与手动取回的原文都留在原会话", async () => {
  for (const automatic of [true, false]) {
    const { app, send, emit, input, open, click } = await chatPage();
    const { messageId } = send("A 的原文");
    if (automatic) emit({ type: "append", status: "full", messageId });
    emit({ type: "done" });
    if (!automatic) click("resend", messageId);
    assert.equal(input.value, "A 的原文");
    await open("B");
    assert.equal(input.value, "");
    app.state.chatDraft = input.value = "B 的草稿";
    await open("s");
    assert.equal(input.value, "A 的原文");
    await open("B");
    assert.equal(input.value, "B 的草稿");
    assert.equal(app.chatWS.sent.length, 1);
  }
});

test("未收到回执就断线，重连、切换和刷新仍能逐条取回，不会自动再发", async () => {
  const storage = new Map<string, string>();
  const page = await chatPage(storage);
  const first = page.send("待核实甲"), second = page.send("待核实乙");
  page.app.chatWS.onclose();
  assert.equal(page.app.state.messages.some((m: any) => m.nudge), false);
  assert.match(page.bar.innerHTML, /待确认/);
  page.app.connect("chat", 1);
  page.app.chatWS.onopen();
  assert.equal(page.app.syncCount, 1);
  await page.open("B");
  assert.equal(page.bar.hidden, true);
  await page.open("s");
  assert.equal(page.app.unsentNudges.length, 2);
  assert.equal(page.app.chatWS.sent.length, 0);

  const next = await chatPage(storage);
  next.app.state.chatBusy = false;
  await next.open("s");
  assert.match(next.bar.innerHTML, /待核实甲/);
  assert.match(next.bar.innerHTML, /待核实乙/);
  next.click("drop", first.messageId);
  next.click("resend", second.messageId);
  assert.equal(next.input.value, "待核实乙");
  assert.equal(next.app.chatWS.sent.length, 0);
  assert.equal(storage.size, 0);
});

test("只以本会话网页用户行的消息 ID 确认送达，翻到旧页也能消除重复提示", async () => {
  const { app, send, emit, open, history, bar } = await chatPage();
  const first = send("相同正文"), second = send("相同正文");
  emit({ type: "append", status: "rejected", messageId: first.messageId });
  emit({ type: "error", error: "模拟失败" });
  const saved = { type: "message", role: "user", text: first.text, origin: { channel: "web" },
    external_message_id: first.messageId };
  history.push(saved);
  await open("B");
  history.splice(0, 1, { ...saved, role: "assistant" }, { ...saved, channel: "qq" },
    { ...saved, origin: { channel: "qq" } }, { ...saved, external_message_id: "other" });
  await open("s");
  assert.equal(app.unsentNudges.length, 2);
  history.push(saved);
  await open("s");
  assert.equal(app.unsentNudges.length, 1);
  assert.equal(app.unsentNudges[0].messageId, second.messageId);
  app.state.paging = { hasMore: true, start: 1 };
  history.splice(0, history.length, { ...saved, external_message_id: second.messageId });
  await app.loadOlder();
  assert.equal(bar.hidden, true);
  assert.equal(app.chatWS.sent.length, 2);
});

for (const older of [false, true]) {
  test(`${older ? "翻到旧页" : "同步历史"}时，其他会话的同 ID 消息不能清掉待确认的补充`, async () => {
    const storage = new Map<string, string>();
    const page = await chatPage(storage);
    const first = page.send("第一句原文"), second = page.send("第二句原文");
    page.emit({ type: "append", status: "rejected", messageId: first.messageId });
    page.emit({ type: "error", error: "模拟断线" });
    const saved = { type: "message", role: "user", text: first.text, channel: "web", external_message_id: first.messageId };
    const loadPage = async (view: typeof page, session: string) => {
      view.history.splice(0, view.history.length, { ...saved, session });
      if (older) {
        view.app.state.paging = { hasMore: true, start: 1 };
        await view.app.loadOlder();
      } else await view.open("s");
      assert.equal(view.app.state.messages[0].external_message_id, first.messageId);
    };
    const pending = () => JSON.parse(storage.get("whalelife.pendingNudges") || "[]")
      .map((entry: any) => [entry.session, entry.messageId, entry.text]);
    const both = [first, second].map(item => ["s", item.messageId, item.text]);
    await loadPage(page, "B");
    assert.deepEqual(pending(), both);
    assert.ok(page.bar.innerHTML.includes(`data-nudge-resend="${first.messageId}"`));
    assert.equal(page.app.chatWS.sent.length, 2);

    const refreshed = await chatPage(storage);
    refreshed.app.state.chatBusy = false;
    await refreshed.open("s");
    assert.deepEqual(pending(), both);
    assert.match(refreshed.bar.innerHTML, /第一句原文/);
    await loadPage(refreshed, "s");
    assert.deepEqual(pending(), both.slice(1));
    assert.doesNotMatch(refreshed.bar.innerHTML, /第一句原文/);
    refreshed.click("resend", second.messageId);
    assert.equal(refreshed.input.value, second.text);
    assert.equal(refreshed.app.chatWS.sent.length, 0);
  });
}

test("明确已送达、已去重的补充不会作为断线草稿再出现，存储不可写时仍能在本页取回", async () => {
  const storage = new Map<string, string>();
  const { app, send, emit, input, bar, click } = await chatPage(storage);
  for (const status of ["accepted", "duplicate"]) {
    const { messageId } = send("已送达");
    emit({ type: "append", status, messageId });
    emit({ type: "append", status: "closed", messageId, text: "晚到的错误" });
    assert.equal(input.value, "");
  }
  assert.equal(storage.size, 0);
  storage.set = () => { throw Error("quota"); };
  const { messageId } = send("本页保留");
  app.chatWS.onclose();
  assert.equal(app.unsentNudges.length, 1);
  assert.match(bar.innerHTML, /刷新前请处理/);
  click("resend", messageId);
  assert.equal(input.value, "本页保留");
  assert.equal(app.chatWS.sent.length, 3);
});
