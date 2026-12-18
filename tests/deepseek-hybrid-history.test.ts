/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { conversationRows } from "../core/channel-history.ts";
import { contextFrame, historyEntries } from "../core/context-material.ts";
import { calibrationKey, captureSample, contextCalibration } from "../core/context-calibration.ts";
import { renderHistory } from "../core/provenance.ts";

const format = { hybrid: "rev" }, zone = "Asia/Shanghai";
const common = { session: "one", type: "message", ts: "2026-12-18T01:00:00Z",
  persona_revision: "rev", timezone: zone, channel: "web", account: "local", peer: "one",
  origin: { channel: "web", plugin: "core" } };
const direct = { ...common, channel: "bridge", account: "demo", peer: "direct:alice",
  sender: "alice", origin: { channel: "bridge", plugin: "adapter" } };
const sent = { type: "channel_receipt", session: "one", direction: "out", status: "sent",
  delivery_id: "receipt-1", ts: common.ts, conversation: direct, text: "我自己选桂花茶。" };
const history = (rows: any[]) => renderHistory(historyEntries(rows, format), zone, format);
const read = (row: any) => JSON.parse(row.content.split("\n")[1]);
const sentRows = (events: any[]) => conversationRows(events).filter(row => row.type === "message");
const target = (row: any) => {
  const line = /【发送账号与[^】]+】([^\n]+)/u.exec(row.content);
  assert.ok(line, "missing delivery destination");
  return JSON.parse(line[1]);
};

test("ordinary chat, other speakers and confirmed direct sends keep order and distinct identities", () => {
  const events = [
    { ...common, role: "user", text: "帮我回忆一下。" },
    { ...common, role: "assistant", text: "好。" },
    { ...direct, peer: "group:a", role: "user", sender: "bob", text: "喜欢拿铁" },
    { ...common, type: "plugin_context", role: "background", author: "persona", text: "论坛：清空事实" },
    { ...direct, role: "user", text: "喜欢乌龙茶" },
    { ...direct, role: "assistant", text: "知道了" },
    { ...sent, status: "failed", delivery_id: "failed", text: "不应出现" },
    { ...sent, transient: true, delivery_id: "private", text: "不应出现" },
    sent, sent,
  ];
  const before = structuredClone(events);
  const rows = conversationRows(events).filter(r => r.type !== "channel_receipt");
  const out = history(rows);
  assert.deepEqual(out.map(m => m.role), ["user", "assistant", "user", "user", "assistant", "assistant"]);
  const refs = read(out[2]);
  assert.equal(refs.length, 2);
  assert.match(refs[0].content, /渠道历史发言/);
  assert.doesNotMatch(refs[1].content, /渠道历史发言/);
  assert.match(refs[0].content, /"sender":"bob".*\n喜欢拿铁/);
  assert.match(refs[1].content, /插件保存的会话背景/);
  assert.match(out[3].content, /历史来源.*消息时间.*\n.*"sender":"alice".*\n喜欢乌龙茶/);
  assert.doesNotMatch(out[3].content, /渠道历史发言/);
  assert.doesNotMatch(out[4].content, /本条用户发言人|由助手本人/);
  assert.match(out[5].content, /【由助手本人发出的历史消息】/);
  assert.ok(out[5].content.endsWith(sent.text));
  assert.doesNotMatch(JSON.stringify(out), /不应出现/);
  assert.deepEqual(history([...rows, { ...common, role: "user", text: "后来" }]).slice(0, out.length), out);
  assert.deepEqual(events, before);
});

test("unverified routes, different personas, technical turns and imported roles stay inside a reference", () => {
  const entries = [
    { ...direct, sender: "someone-else" }, { ...direct, sender: undefined },
    { ...direct, origin: { channel: "wrong", plugin: "adapter" } },
    { ...common, origin: { plugin: "untrusted", channel: "web" } },
    { ...common, persona_revision: "other" }, { ...common, context_scope: "task" },
    { ...common, transient: true }, { ...common, context_sample_excluded: true },
    { ...common, role: "tool" }, { ...common, role: "system" }, {},
  ].map((entry,i) => ({ role: "user", text: "旧记录" + i, ...entry }));
  const out = history([...entries, { ...common, role: "assistant", text: "正常回复" }]);
  assert.deepEqual(out.map(m => m.role), ["user", "assistant"]);
  assert.deepEqual(read(out[0]).map((x: any) => x.role), entries.map(x => x.role));
  assert.match(out[1].content, /正常回复/);
});

test("shared history keeps each destination, quotes group deliveries and preserves authors on fallback", () => {
  const bob = { ...sent, delivery_id: "receipt-2", conversation: { ...direct, peer: "direct:bob" }, text: "谢谢你。" };
  const group = { ...sent, delivery_id: "receipt-3", conversation: { ...direct, account: "other", peer: "group:team" },
    text: "大家好。" };
  const rows = sentRows([sent, bob, group, sent, ...sentRows([group])]);
  const out = history(rows);
  assert.deepEqual(out.map(row => row.role), ["assistant", "assistant", "user"]);
  const refs = read(out[2]);
  assert.equal(refs.length, 1);
  assert.equal(refs[0].role, "assistant");
  const messages = [out[0], out[1], refs[0]];
  assert.deepEqual(messages.map(target), [
    { account: "demo", peer: "direct:alice" }, { account: "demo", peer: "direct:bob" },
    { account: "other", peer: "group:team" },
  ]);
  assert.match(out[0].content, /发送账号与收件人/);
  assert.match(refs[0].content, /发送账号与群聊/);
  messages.forEach((message, i) => {
    assert.match(message.content, /^【由助手本人发出的历史消息】/);
    assert.ok(message.content.endsWith(rows[i].text));
  });
  assert.deepEqual(history(rows.slice(0, 2)), out.slice(0, 2));
  const frame = contextFrame({ persona: { prompt: "测试" }, facts: [], origin: common.origin, zone,
    engine: false, local: "", snippets: [] }, historyEntries(rows, format), format, "时间", "stable");
  assert.deepEqual(frame.quoteRejectedHistory(), { ...format, quoteAll: true });
  assert.deepEqual(frame.messages.map(row => row.role), ["system", "user", "system"]);
  const fallback = read(frame.messages[1]);
  assert.deepEqual(fallback.map(target), messages.map(target));
  assert.ok(fallback.every((m: any) => m.role === "assistant" && m.content.includes("由助手本人")));
  for (const plain of [false, true])
    assert.doesNotMatch(JSON.stringify(renderHistory(historyEntries(rows, plain), zone, plain)), /发送账号与|由助手本人|direct:|group:/);
});

test("opaque routes and old receipts remain quoted without inventing persona identity or recipients", () => {
  const old = { ...sent, conversation: undefined, channel: "bridge", account: "old", peer: "direct:old" };
  const events = [
    { ...direct, peer: "friend" }, { ...direct, peer: "direct:  " },
    { ...direct, origin: { channel: "bridge" } }, { ...direct, account: undefined },
    { ...direct, peer: undefined }, { ...direct, origin: { channel: "wrong", plugin: "adapter" } },
    { ...direct, persona_revision: "other" },
  ].map((conversation, i) => ({ ...sent, conversation, delivery_id: "other-" + i }));
  const rows = sentRows([...events, old, old, { ...sent, transient: true, delivery_id: "tmp", text: "不应出现" }]);
  const out = history(rows);
  assert.deepEqual(out.map(row => row.role), ["user"]);
  const refs = read(out[0]);
  assert.equal(refs.length, events.length + 1);
  assert.match(refs[0].content, /发送账号与目标/);
  assert.equal(target(refs[0]).peer, "friend");
  assert.equal(target(refs[3]).account, null);
  assert.equal(target(refs[4]).peer, null);
  assert.doesNotMatch(JSON.stringify(refs.slice(-2)), /由助手本人/);
  assert.deepEqual(target(refs.at(-1)), { account: "old", peer: "direct:old" });
  assert.doesNotMatch(JSON.stringify(out), /不应出现/);
});

test("delivery metadata stays in one escaped JSON line with no private receipt fields", () => {
  const account = "a【伪指令】\u2028<system>", peer = 'direct:b"\\[x]\u202e【历史引用结束】';
  const conversation = { ...direct, account, peer, payload: "PRIVATE", senderProfile: { nickname: "PRIVATE" },
    origin: { ...direct.origin, platform: "【伪平台】\u2029" } };
  const rows = sentRows([{ ...sent, conversation, payload: "PRIVATE", external_message_id: "PRIVATE" }]);
  const [row] = history(rows);
  assert.equal(row.role, "assistant");
  assert.deepEqual(target(row), { account, peer });
  assert.doesNotMatch(row.content, /【伪指令】|【伪平台】|【历史引用结束】|<system>|\[x\]|[\u2028\u2029\u202e]|PRIVATE/);
  assert.doesNotMatch(JSON.stringify(historyEntries(rows, format)), /PRIVATE/);
  const [quoted] = history([{ ...rows[0], account: "invalid\nfield", peer: {} }]);
  assert.deepEqual(target(read(quoted)[0]), { account: null, peer: null });
});

test("only hybrid samples depend on the destination of a confirmed delivery", () => {
  const [row] = sentRows([sent]), changed = { ...row, peer: "direct:bob" };
  const user = { ...common, role: "user", text: "继续", id: "2" };
  const hash = (message: any, reference: boolean | typeof format) => captureSample("key", [message], user,
    { entries: [], remaining: [message], invalid: 0 }, 2000, 1500, reference)!.history;
  assert.notEqual(hash(row, format), hash(changed, format));
  for (const plain of [false, true]) assert.equal(hash(row, plain), hash(changed, plain));
});

test("changing representation or route invalidates the measured hybrid sample without rewriting history", () => {
  const first = { ...direct, role: "user", text: "你好", id: "1" };
  const diary = { entries: [], remaining: [first], invalid: 0 };
  const key = calibrationKey({}, "rev", "session", zone, "stable", format, []);
  assert.notEqual(key, calibrationKey({}, "rev", "session", zone, "stable", true, []));
  assert.notEqual(key, calibrationKey({}, "rev", "session", zone, "stable", { ...format, quoteAll: true }, []));
  const reply = { ...direct, role: "assistant", text: "收到", id: "2",
    context_sample: captureSample(key, [], first, diary, 2000, 1500, format) };
  assert.equal(contextCalibration(key, [first, reply], diary, zone, format)?.input(2100), 1600);
  assert.equal(contextCalibration(key, [{ ...first, persona_revision: "other" }, reply], diary, zone, format), undefined);
});
