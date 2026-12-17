/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { conversationRows } from "../core/channel-history.ts";
import { historyEntries } from "../core/context-material.ts";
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
