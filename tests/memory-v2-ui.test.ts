import { test } from "node:test";
import assert from "node:assert/strict";
const { renderMemory, bindMemory, loadMemory } = await import(
  new URL("../core/ui/memory.js", import.meta.url).href
);

function fixture(tab = "local-facts", text = "") {
  const nodes: Record<string, any> = {};
  for (const selector of [
    "#memory-local-facts",
    "#local-facts-count",
    "[data-local-facts-save]",
    "[data-local-facts-reload]",
    "[data-memory-refresh]",
    "[data-memory-backup]",
  ])
    nodes[selector] = { value: text, disabled: false };
  const state: any = {
    session: "one",
    page: "memory",
    memoryTab: tab,
    memoryLoadedTab: tab,
    memoryLoadedSession: "one",
    memoryDetails: { text, revision: "v1", history: [] },
    localFactsDrafts: { one: { text, revision: "v1" } },
  };
  const errors: string[] = [];
  return {
    state,
    nodes,
    errors,
    content: {
      querySelector: (selector: string) => nodes[selector] || null,
      querySelectorAll: () => [],
    },
    toast(message: string, error: boolean) {
      if (error) errors.push(message);
    },
    render() {},
    dialog() {},
  };
}

test("cognition maintenance exposes provenance and rollback without reviving superseded records", () => {
  const app = fixture("knowledge");
  app.state.memoryDetails = { items: [
    { id: "old", kind: "cognition", status: "superseded", superseded_by: "new", text: "旧判断" },
    { id: "new", kind: "cognition", status: "active", supersedes: ["old"], text: "新判断",
      change_reason: "<script>unsafe()</script>", uncertain: true },
    { id: "review", kind: "cognition", status: "review", text: "待确认",
      review: { reason: "资料矛盾", evidence: ["event"] } },
  ] };
  const html = renderMemory(app);
  assert.match(html, /包含已归档、已替代与待复核/);
  assert.match(html, /data-knowledge-action="undo" data-record-id="new"/);
  assert.match(html, /data-knowledge-action="restore" data-record-id="review"/);
  assert.doesNotMatch(html, /data-knowledge-action="restore" data-record-id="old"/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /含不确定判断/);
});

test("saved backgrounds show original authorship, source and ordered parts without knowledge-edit actions", () => {
  const app = fixture("knowledge");
  const keyword = "找到末尾";
  const original = "开头\n" + "长文".repeat(550) + keyword + " <正文>";
  const common = { kind: "plugin_context", owner: "example-addon", origin: { plugin: "example-addon",
    platform: "桌游", action: "感想<&>" }, ts: "2026-12-01T08:00:00Z", persona_name: "此前的人格" };
  app.state.knowledgeQuery = keyword;
  app.state.memoryDetails = { memberships: ["shared"], spaces: [{ id: "shared", joined: true }], items: [
    { ...common, id: "part-a", author: "persona", persona_name: "阿鲸<原名>", part_index: 1, part_count: 3,
      text: original, occurred_at: "2026-11-30T09:00:00Z" },
    { ...common, id: "part-b", author: "plugin", status: "archived", part_index: 0, part_count: 1, text: "单段原文" },
    { id: "event", kind: "episode", status: "active", text: "普通经历" },
  ] };
  const [persona, plugin, episode] = [...renderMemory(app).matchAll(/<article\b[^>]*>[\s\S]*?<\/article>/g)].map(m => m[0]);
  assert.match(persona, /会话背景/);
  assert.match(persona, /作者：人格「阿鲸&lt;原名&gt;」/);
  assert.match(persona, /来源：example-addon \/ 桌游 \/ 感想&lt;&amp;&gt;/);
  assert.match(persona, /第 2 \/ 3 片/);
  assert.match(persona, /保存于/);
  assert.match(persona, /发生于/);
  assert.match(persona, /<summary>[\s\S]*找到末尾 &lt;正文&gt;[\s\S]*?<\/summary>/);
  assert.ok(persona.includes(original.replace("<正文>", "&lt;正文&gt;")));
  assert.match(plugin, /作者：插件「example-addon」/);
  assert.match(plugin, /单段原文/);
  assert.match(plugin, /已归档/);
  assert.doesNotMatch(plugin, /此前的人格|第 1 \/ 1 片|<details/);
  assert.doesNotMatch(persona + plugin, /data-knowledge-(action|share)|鲜活度|召回依据/);
  assert.match(episode, /data-knowledge-action="pin"/);
  assert.match(episode, /data-knowledge-share="event"/);
});

test("the timeline folds sent receipt fingerprints and keeps ordinary messages separate", () => {
  const app = fixture("knowledge");
  const fingerprint = "ab".repeat(32);
  const marker = `[示例 临时私聊；正文不留存；指纹 ${fingerprint}]`;
  const sent = { kind: "episode", source: "assistant", delivery_status: "sent",
    origin: { plugin: "example", channel: "example", platform: "示例 私聊", action: "发送消息" } };
  const incoming = { kind: "episode", source: "user",
    origin: { plugin: "example", channel: "example", platform: "示例 私聊", action: "接收消息" } };
  const quoted = `这段文字是示例：\n${marker}`;
  app.state.memoryDetails = { items: [
    { ...sent, id: "sent_" + "1".repeat(64), delivery_id: "delivery_a", text: marker, delivery_display: {} },
    { ...sent, id: "sent_" + "2".repeat(64), delivery_id: "delivery_b", text: "我去查一下。" },
    { ...sent, id: "sent_" + "3".repeat(64), delivery_id: "delivery_c", text: quoted },
    { ...incoming, id: "user-a", text: marker },
    { ...incoming, id: "user-b", text: "这是我的第二条消息。" },
    { ...sent, id: "sent_" + "4".repeat(64), delivery_id: "delivery_d", text: marker,
      delivery_display: { action: "接话", sentParts: 2 } },
  ] };
  const cards = [...renderMemory(app).matchAll(/<article\b[^>]*>[\s\S]*?<\/article>/g)].map(m => m[0]);
  assert.equal(cards.length, 6);
  const visible = (card: string) => card.replace(/<details\b[^>]*>[\s\S]*?<\/details>/g, "");
  assert.match(visible(cards[0]), /示例/);
  assert.match(visible(cards[0]), /已.{0,20}(发送|发出)|发送成功/);
  assert.ok(!visible(cards[0]).includes(fingerprint));
  assert.doesNotMatch(cards[0], /<details\b[^>]*\bopen\b/);
  assert.ok(cards[0].includes(fingerprint));
  assert.match(visible(cards[1]), /我去查一下。/);
  assert.doesNotMatch(visible(cards[1]), /接话|2\s*段/);
  assert.ok(visible(cards[2]).includes(quoted));
  assert.ok(visible(cards[3]).includes(marker));
  assert.match(visible(cards[4]), /这是我的第二条消息。/);
  assert.match(visible(cards[5]), /接话/);
  assert.match(visible(cards[5]), /2\s*段/);
  assert.ok(!visible(cards[5]).includes(fingerprint));
  assert.ok(cards[5].includes(fingerprint));
  assert.doesNotMatch(cards[5], /<details\b[^>]*\bopen\b/);
});

test("local fact editor counts Unicode code points and refuses the total beyond 100", async (t) => {
  const app = fixture("local-facts", "鲸".repeat(99) + "🐋");
  let html = renderMemory(app);
  assert.match(html, /100 \/ 100 字符/);
  assert.doesNotMatch(html, /data-local-facts-save disabled/);
  assert.match(html, /共享事实对 AI 只读/);
  bindMemory(app);
  const input = app.nodes["#memory-local-facts"];
  input.value += "\n";
  input.oninput();
  assert.equal(app.nodes["[data-local-facts-save]"].disabled, true);
  assert.match(app.nodes["#local-facts-count"].textContent, /101 \/ 100/);
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    throw Error("unexpected network");
  });
  await app.nodes["[data-local-facts-save]"].onclick();
  assert.equal(requests, 0);
  assert.match(app.errors[0], /100/);
  html = renderMemory(app);
  assert.match(html, /data-local-facts-save disabled/);
});

test("local fact saving binds the loaded session and revision, rejects stale-session handlers", async (t) => {
  const app = fixture("local-facts", "测试事实");
  bindMemory(app);
  const posts: any[] = [];
  t.mock.method(globalThis, "fetch", async (path: any, init: any) => {
    if (init.method === "POST") {
      posts.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ text: "测试事实", revision: "v2" }));
    }
    return new Response(
      JSON.stringify(
        String(path).startsWith("/api/memory/local-facts")
          ? { text: "测试事实", revision: "v2" }
          : String(path).startsWith("/api/session/")
            ? { error: "fixture" }
            : {
                root: "memory",
                bytes: 0,
                facts: { count: 0 },
                summaries: { count: 0, bytes: 0 },
                sessions: { count: 0, bytes: 0, items: [] },
              },
      ),
    );
  });
  await app.nodes["[data-local-facts-save]"].onclick();
  assert.deepEqual(posts, [{ id: "one", text: "测试事实", revision: "v1" }]);
  assert.equal(app.state.localFactsDrafts.one.revision, "v2");
  app.state.memorySession = "two";
  await app.nodes["[data-local-facts-save]"].onclick();
  assert.equal(posts.length, 1);
  assert.match(app.errors[0], /档案已改变/);
  assert.match(renderMemory(app), /正在读取记忆/);
  assert.doesNotMatch(renderMemory(app), /id="memory-local-facts"/);
});

test("late memory responses cannot replace a different session's facts", async (t) => {
  const app = fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  t.mock.method(globalThis, "fetch", async () => {
    await gate;
    return new Response(JSON.stringify({ text: "old result", revision: "v2" }));
  });
  const request = loadMemory(app);
  app.state.memorySession = "two";
  release();
  await request;
  assert.equal(app.state.memoryLoadedSession, "one");
  assert.equal(app.state.localFactsDrafts.two, undefined);
});

test("knowledge view escapes sources and separates measured cumulative usage from context", () => {
  const app = fixture("knowledge");
  const marker = '<img src=x onerror="bad()">';
  app.state.memoryDetails = {
    items: [
      {
        id: '" onclick="bad',
        kind: "cognition",
        text: marker,
        source: marker,
        ts: "2026-10-28T00:00:00Z",
        status: "archived",
        freshness: 0.5,
        reason: marker,
        evidence: [marker],
      },
    ],
    usage: {
      chat: { input_tokens: 1000, output_tokens: 100, requests: 2 },
      memory: {
        input_tokens: 300,
        output_tokens: 30,
        requests: 2,
        unknown_requests: 1,
      },
    },
    spaces: [{ id: "team", name: "项目", joined: true }],
    memberships: ["team"],
    trace: { query: "旧事", selected: ["a"], estimated_tokens: 50 },
    settings: {},
  };
  const html = renderMemory(app);
  assert.ok(!html.includes(marker));
  assert.match(html, /&lt;img/);
  assert.match(html, /鲜活度 50%/);
  assert.match(html, /召回依据/);
  assert.match(html, /data-knowledge-action="restore"/);
  assert.match(html, /分享到空间/);
  assert.match(html, /聊天累计/);
  assert.match(html, /记忆整理累计/);
  assert.match(html, /估算 50 tokens/);
  assert.match(html, /已报告：300 输入/);
  assert.match(html, /含 1 次未报告用量请求/);
  assert.match(
    html,
    /name="daily_memory_tokens" required min="0" max="10000000" step="1" value="500000"/,
  );
  assert.match(html, /0 会停止后续整理。已有有效日记仍可使用/);
  assert.match(html, /name="unlimited_memory_tokens">不限制每日整理额度/);
  assert.match(html, /高额费用[^<]*服务商账单/);
  app.state.memoryDetails.settings = { unlimited_memory_tokens: "true" };
  assert.doesNotMatch(renderMemory(app), /name="unlimited_memory_tokens" checked/);
});

test("daily memory budget can be set to zero independently from retrieval settings", async (t) => {
  const app = fixture("knowledge");
  delete app.nodes["#memory-local-facts"];
  const submit = { disabled: false };
  const form: any = { querySelector: () => submit };
  app.nodes["#memory-settings-form"] = form;
  app.state.memoryDetails = { memberships: ["team"] };
  const values = new Map([
    ["enabled", "on"],
    ["half_life_days", "30"],
    ["recall_tokens", "800"],
    ["daily_memory_tokens", "0"],
  ]);
  t.mock.method(globalThis, "FormData", function () {
    return {
      get: (key: string) => values.get(key),
      has: (key: string) => values.has(key),
    } as any;
  });
  const posts: any[] = [];
  t.mock.method(globalThis, "fetch", async (_path: any, init: any) => {
    if (init.method === "POST") posts.push(JSON.parse(init.body));
    return new Response(JSON.stringify({}));
  });
  bindMemory(app);
  await form.onsubmit({ preventDefault() {} });
  assert.deepEqual(posts, [
    {
      id: "one",
      settings: {
        enabled: true,
        half_life_days: 30,
        recall_tokens: 800,
        daily_memory_tokens: 0,
        unlimited_memory_tokens: false,
      },
      memberships: ["team"],
    },
  ]);
  assert.deepEqual(app.errors, []);
});

test("the unlimited control preserves the disabled numeric value and only posts a changed budget", async t => {
  const app = fixture("knowledge");
  const form: any = { querySelector: () => ({}) };
  const daily = { disabled: false, value: "42000" };
  const unlimited: any = { checked: false };
  app.nodes["#memory-settings-form"] = form;
  app.nodes["#memory-daily-limit"] = daily;
  app.nodes["#memory-unlimited"] = unlimited;
  const retrieval = { enabled: true, half_life_days: 30, recall_tokens: 900 };
  const saved = { ...retrieval, recall_tokens: 800, daily_memory_tokens: 42000 };
  app.state.memoryDetails = { settings: saved, memberships: [] };
  const posts: any[] = [];
  t.mock.method(globalThis, "FormData", function () {
    const data = new Map([["enabled", "on"], ["half_life_days", "30"], ["recall_tokens", "900"]]);
    if (unlimited.checked) data.set("unlimited_memory_tokens", "on");
    if (!daily.disabled) data.set("daily_memory_tokens", daily.value);
    return data as any;
  });
  t.mock.method(globalThis, "fetch", async (_path: any, init: any) => {
    if (init.method === "POST") {
      const { settings } = JSON.parse(init.body);
      posts.push(settings);
      Object.assign(saved, settings);
    }
    return new Response(JSON.stringify(String(_path).startsWith("/api/memory/knowledge?")
      ? { settings: saved, memberships: [] } : null));
  });
  const submit = async () => {
    await form.onsubmit({ preventDefault() {} });
    bindMemory(app);
  };
  bindMemory(app);
  await submit();
  assert.deepEqual(posts[0], retrieval);
  unlimited.checked = true;
  unlimited.onchange();
  assert.equal(daily.disabled, true);
  await submit();
  assert.deepEqual(posts[1], { ...retrieval, unlimited_memory_tokens: true });
  const html = renderMemory(app);
  assert.match(html, /name="unlimited_memory_tokens" checked/);
  assert.match(html, /name="daily_memory_tokens"[^>]*value="42000" disabled/);
  await submit();
  assert.deepEqual(posts[2], retrieval);
  unlimited.checked = false;
  unlimited.onchange();
  assert.equal(daily.disabled, false);
  assert.equal(daily.value, "42000");
  await submit();
  assert.deepEqual(posts[3], { ...retrieval, unlimited_memory_tokens: false });
  assert.deepEqual(app.errors, []);
});

test("joining a space does not submit a first budget choice or replay an old unlimited setting", async t => {
  const app: any = fixture("spaces");
  const toggle: any = { dataset: { spaceJoined: "false", spaceToggle: "team" } };
  app.content.querySelectorAll = (selector: string) => selector === "[data-space-toggle]" ? [toggle] : [];
  const retrieval = { enabled: true, half_life_days: 30, recall_tokens: 800 };
  const posts: any[] = [];
  t.mock.method(globalThis, "fetch", async (_path: any, init: any) => {
    if (init.method === "POST") posts.push(JSON.parse(init.body));
    return new Response(JSON.stringify({}));
  });
  for (const budget of [{ daily_memory_tokens: 20000 }, { daily_memory_tokens: 0, unlimited_memory_tokens: true }]) {
    app.state.memoryDetails = { settings: { ...retrieval, ...budget }, memberships: [] };
    bindMemory(app);
    await toggle.onclick();
    assert.deepEqual(posts.at(-1), { id: "one", settings: retrieval, memberships: ["team"] });
  }
  assert.deepEqual(app.errors, []);
});

test("shared spaces show explicit membership without implying local facts are shared", () => {
  const app = fixture("spaces");
  app.state.memoryDetails = {
    spaces: [
      { id: "a", name: "甲" },
      { id: "b", name: "乙" },
    ],
    memberships: ["b"],
  };
  const html = renderMemory(app);
  assert.match(html, /data-space-toggle="a" data-space-joined="false"/);
  assert.match(html, /data-space-toggle="b" data-space-joined="true"/);
  assert.match(html, /独立事实不会自动共享/);
  assert.match(html, /退出只改变所选会话的检索范围/);
});

test("session transcript previews one escaped projection before a reversible explicit confirmation", async t => {
  const app: any = fixture("sessions");
  const view: any = { dataset: { session: "viewed" } };
  const toggle: any = { dataset: { toolProjection: "1" }, isConnected: true };
  app.content.querySelectorAll = (selector: string) => selector === "[data-session]" ? [view] : [];
  let html = "", enabled = false;
  app.dialog = (_title: string, body: string) => { html = body; };
  const globals = globalThis as any, before = globals.document;
  globals.document = { querySelectorAll: () => [toggle], querySelector: () => ({}) };
  t.after(() => { if (before === undefined) delete globals.document; else globals.document = before; });
  const posts: any[] = [];
  t.mock.method(globalThis, "fetch", async (path: any, init: any) => {
    if (init.method === "POST") {
      assert.equal(path, "/api/memory/session/tool-projection");
      const decision = JSON.parse(init.body);
      posts.push(decision);
      enabled = decision.enabled;
      return Response.json({ enabled });
    }
    assert.match(path, /memory\/session\?id=viewed/);
    return Response.json({ total: 2, items: [{ id: "user", role: "user", text: "未动" },
      { id: "reply", role: "assistant", text: "前文 <script> 后文" }],
      tool_projections: [{ record_id: "reply", revision: "exact", text: "<preview>", enabled }] });
  });
  bindMemory(app);
  await view.onclick();
  assert.equal(posts.length, 0);
  assert.match(html, /<details><summary>预览隐藏工具标记后的模型上下文/);
  assert.match(html, /前文 &lt;script&gt; 后文/);
  assert.match(html, /&lt;preview&gt;/);
  assert.doesNotMatch(html, /data-tool-projection="0"/);
  await toggle.onclick();
  assert.match(html, /确认恢复原文到模型上下文/);
  await toggle.onclick();
  assert.deepEqual(posts, [true, false].map(enabled => ({ id: "viewed", record_id: "reply", revision: "exact", enabled })));
  assert.deepEqual(app.errors, []);
});
