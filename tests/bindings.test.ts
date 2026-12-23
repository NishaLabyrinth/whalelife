import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { temporaryDirectory } from "./temporary-directory.ts";
import { join } from "node:path";
import { Logger } from "../core/logger.ts";
import { ModelConfig, resolveChatModel } from "../core/model-config.ts";

const { renderBindings, bindBindings } = await import(
  new URL("../core/ui/views.js", import.meta.url).href
);

async function fixture(activePersona = "whale") {
  const root = await temporaryDirectory("whale-bindings-");
  await mkdir(join(root, "config"));
  const config: any = {
    providers: [
      {
        id: "test",
        name: "测试连接",
        protocol: "openai-compatible",
        base_url: "https://models.example/v1",
        api_key: "fixture-secret",
        enabled: true,
      },
    ],
    models: ["chat-one", "chat-two"].map((id) => ({
      id,
      name: id,
      provider: "test",
      model: id,
      type: "chat",
      enabled: true,
      parameters: {},
    })),
    model_bindings: { chat: "chat-one" },
    personas: {
      whale: {
        name: "鲸鲸",
        model: null,
        file: "memory/personas/whale.md",
        permission: "ask",
      },
      helper: {
        name: "研究助手",
        model: "chat-one",
        file: "memory/personas/helper.md",
        permission: "off",
      },
    },
    channels: {
      web: { persona: activePersona, permission: "full", keep: "web-setting" },
      local: { keep: "another-channel" },
    },
    custom: { keep: "untouched" },
  };
  const file = join(root, "config/config.json");
  await writeFile(file, JSON.stringify(config, null, 2));
  const manager = new ModelConfig(root, config, new Logger(join(root, "logs")));
  const input = () => {
    const s = manager.snapshot();
    return {
      revision: s.revision,
      providers: s.providers,
      models: s.models,
      bindings: s.bindings,
      personaModels: Object.fromEntries(s.personas.map((p) => [p.id, p.model])),
    };
  };
  return { root, file, config, manager, input };
}

test("active persona and workspace binding persist together without changing persona overrides", async () => {
  const f = await fixture();
  const edit = { ...f.input(), activePersona: "helper" };
  edit.bindings.chat = "chat-two";
  const saved = await f.manager.save(edit);
  const disk = JSON.parse(await readFile(f.file, "utf8"));
  assert.equal(saved.activePersona, "helper");
  assert.equal(saved.bindings.chat, "chat-two");
  assert.equal(disk.channels.web.persona, "helper");
  assert.equal(disk.model_bindings.chat, "chat-two");
  assert.equal(disk.channels.web.permission, "full");
  assert.equal(disk.channels.web.keep, "web-setting");
  assert.deepEqual(disk.channels.local, { keep: "another-channel" });
  assert.deepEqual(disk.custom, { keep: "untouched" });
  assert.equal(f.config.channels.web.persona, "helper");
  assert.equal(resolveChatModel(f.config, "helper").model, "chat-one");
  const restarted = new ModelConfig(
    f.root,
    disk,
    new Logger(join(f.root, "logs")),
  );
  assert.equal(restarted.snapshot().activePersona, "helper");
  assert.equal(restarted.snapshot().bindings.chat, "chat-two");
});

test("invalid active persona rejects the whole write without partially saving model bindings", async () => {
  const f = await fixture();
  const before = await readFile(f.file, "utf8");
  for (const activePersona of ["missing", "", "__proto__", null, 1, []]) {
    const edit = { ...f.input(), activePersona };
    edit.bindings.chat = "chat-two";
    await assert.rejects(f.manager.save(edit), /当前人格必须选择已存在的人格/);
    assert.equal(await readFile(f.file, "utf8"), before);
    assert.equal(f.config.channels.web.persona, "whale");
    assert.equal(f.manager.snapshot().bindings.chat, "chat-one");
  }
});

test("older model-only saves preserve the active persona when the optional field is absent", async () => {
  const f = await fixture("helper");
  const edit = f.input();
  edit.bindings.chat = "chat-two";
  assert.equal(Object.hasOwn(edit, "activePersona"), false);
  await f.manager.save(edit);
  const disk = JSON.parse(await readFile(f.file, "utf8"));
  assert.equal(disk.channels.web.persona, "helper");
  assert.equal(f.manager.snapshot().activePersona, "helper");
  assert.equal(disk.model_bindings.chat, "chat-two");
});

test("a rejected model binding cannot publish the requested persona switch", async () => {
  const f = await fixture();
  const before = await readFile(f.file, "utf8");
  const edit = { ...f.input(), activePersona: "helper" };
  edit.bindings.chat = "missing-model";
  await assert.rejects(f.manager.save(edit), /绑定的模型/);
  assert.equal(await readFile(f.file, "utf8"), before);
  assert.equal(f.manager.snapshot().activePersona, "whale");
});

function uiFixture() {
  return {
    state: {
      chatBusy: false,
      config: {
        revision: "revision-one",
        timezone: "Asia/Shanghai",
        activePersona: "whale",
        providers: [{ id: "test", name: "测试连接", enabled: true }],
        models: ["chat-one", "chat-two"].map((id) => ({
          id,
          name: id,
          type: "chat",
          provider: "test",
          enabled: true,
        })),
        bindings: {
          chat: "chat-one",
          embedding: null,
          rerank: null,
          image: null,
          stt: null,
          tts: null,
        },
        personas: [
          { id: "whale", name: "鲸鲸", model: null },
          { id: "helper", name: "研究助手", model: "chat-one" },
        ],
      },
    },
  } as any;
}

test("bindings page shows the selected persona, dedicated-model priority, and editing entry", () => {
  const app = uiFixture();
  app.state.config.activePersona = "helper";
  app.state.config.personas[1].name = '<img src=x onerror="alert(1)">';
  const html = renderBindings(app);
  assert.match(html, /id="active-persona" name="activePersona"/);
  assert.match(html, /value="helper" selected/);
  assert.match(html, /专用模型「chat-one」优先于工作空间的对话模型/);
  assert.match(html, /href="#personas"/);
  assert.ok(html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"));
  assert.doesNotMatch(html, /<img\b/);
  app.state.chatBusy = true;
  assert.match(renderBindings(app), /id="active-persona"[^>]*disabled/);
});

async function withBindingForm(
  app: any,
  action: (form: any, values: Map<string, string>, nodes: any) => Promise<void>,
) {
  const values = new Map<string, string>([
    ["activePersona", "whale"],
    ["binding_chat", "chat-one"],
  ]);
  const nodes: any = {
    "#active-persona": { value: "whale" },
    "#active-persona-routing": { textContent: "" },
    "[type=submit]": { disabled: false },
    "#bindings-error": { textContent: "" },
    "#active-session": { value: app.state.session },
    "#apply-session": { disabled: true },
    "#new-session": {},
    "#session-switch-error": { textContent: "" },
  };
  const form: any = { querySelector: (selector: string) => nodes[selector] };
  const documentDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "document",
  );
  const formDataDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "FormData",
  )!;
  class TestFormData {
    get(name: string) {
      return values.get(name) ?? null;
    }
  }
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { querySelector: (selector: string) => selector === "#bindings-form" ? form : selector === "#save-bindings" ? nodes["[type=submit]"] : nodes[selector] || null },
  });
  Object.defineProperty(globalThis, "FormData", {
    ...formDataDescriptor,
    value: TestFormData,
  });
  app.configDraft = () => {
    const c = structuredClone(app.state.config);
    return {
      revision: c.revision,
      timezone: c.timezone,
      providers: c.providers,
      models: c.models,
      bindings: c.bindings,
      personaModels: Object.fromEntries(
        c.personas.map((p: any) => [p.id, p.model]),
      ),
    };
  };
  try {
    bindBindings(app);
    await action(form, values, nodes);
  } finally {
    if (documentDescriptor)
      Object.defineProperty(globalThis, "document", documentDescriptor);
    else Reflect.deleteProperty(globalThis, "document");
    Object.defineProperty(globalThis, "FormData", formDataDescriptor);
  }
}

test("one bindings submit saves model and persona together while keeping the current session", async () => {
  const app = uiFixture();
  const events: string[] = [];
  let saved: any;
  app.saveConfig = async (next: any) => {
    saved = next;
    events.push("save");
  };
  app.newSession = () => events.push("new-session");
  await withBindingForm(app, async (form, values, nodes) => {
    values.set("activePersona", "helper");
    values.set("binding_chat", "chat-two");
    values.set("timezone", "America/New_York");
    nodes["#active-persona"].value = "helper";
    nodes["#active-persona"].onchange();
    assert.match(
      nodes["#active-persona-routing"].textContent,
      /专用模型「chat-one」优先/,
    );
    await form.onsubmit({ preventDefault() {} });
    assert.equal(nodes["#bindings-error"].textContent, "");
  });
  assert.deepEqual(events, ["save"]);
  assert.equal(saved.timezone, "Asia/Shanghai", "hidden timezone stays unchanged when saving model/persona choices");
  assert.equal(saved.activePersona, "helper");
  assert.equal(saved.bindings.chat, "chat-two");
  assert.equal(saved.personaModels.helper, "chat-one");
});

test("current session changes only after explicit apply; rejected switches keep the previous session", async () => {
  const app = uiFixture();
  app.state.session = "one";
  app.state.sessions = [{ id: "one", name: "当前" }, { id: "two", name: "另一个" }];
  const switches: string[] = [];
  app.toast = () => {};
  app.newSession = () => assert.fail("selecting a session must not create one");
  app.useSession = async (id: string) => { switches.push(id); app.state.session = id; };
  await withBindingForm(app, async (_form, _values, nodes) => {
    const select = nodes["#active-session"], apply = nodes["#apply-session"];
    select.value = "two";
    select.onchange();
    assert.equal(app.bindingsDirty, true);
    assert.deepEqual(switches, []);
    assert.equal(app.state.session, "one");
    assert.equal(apply.disabled, false);
    await apply.onclick();
    assert.deepEqual(switches, ["two"]);
    assert.equal(app.state.session, "two");
    select.value = "one";
    select.onchange();
    app.useSession = async () => { throw Error("会话已删除"); };
    await apply.onclick();
    assert.equal(app.state.session, "two");
    assert.match(nodes["#session-switch-error"].textContent, /会话已删除/);
    assert.equal(apply.disabled, false);
    select.value = "two";
    select.onchange();
    assert.equal(apply.disabled, true);
  });
  assert.doesNotMatch(renderBindings(app), /name="timezone"|id="timezone-options"/);
});

test("busy chat blocks persona changes even if a disabled selector is bypassed", async () => {
  const app = uiFixture();
  app.state.chatBusy = true;
  app.saveConfig = async () => assert.fail("busy persona switch must not save");
  app.newSession = () =>
    assert.fail("busy persona switch must not reset history");
  await withBindingForm(app, async (form, values, nodes) => {
    values.set("activePersona", "helper");
    await form.onsubmit({ preventDefault() {} });
    assert.match(nodes["#bindings-error"].textContent, /等待当前回复结束/);
    assert.equal(nodes["[type=submit]"].disabled, false);
  });
});

test("an unchanged persona or failed save never resets the current session", async () => {
  const app = uiFixture();
  let saves = 0;
  app.saveConfig = async () => {
    saves++;
  };
  app.newSession = () => assert.fail("session must be kept");
  await withBindingForm(app, async (form, values, nodes) => {
    await form.onsubmit({ preventDefault() {} });
    assert.equal(saves, 1);
    values.set("activePersona", "helper");
    app.saveConfig = async () => {
      throw Error("配置已被其他窗口修改");
    };
    await form.onsubmit({ preventDefault() {} });
    assert.match(nodes["#bindings-error"].textContent, /其他窗口修改/);
    assert.equal(nodes["[type=submit]"].disabled, false);
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function pendingPersona(t: TestContext) {
  const { bindPersonas } = await import(new URL("../core/ui/personas.js", import.meta.url).href);
  const app = uiFixture(), config = app.state.config;
  const draft = { name: "临时新建丙", model: "chat-one", prompt: "第一版正文 🐳", dirty: true, configRevision: config.revision };
  const helper = { ...draft, name: "研究助手", prompt: "另一份未保存的草稿" };
  Object.assign(app.state, { personaSelection: "new", personaDrafts: { new: draft, helper } });
  let form: any;
  const visit = (page: string) => {
    app.state.page = page;
    form = null;
    app.content = {
      querySelector: (key: string) => key === "#persona-form" ? form : key === "[data-new-persona]" ? {} : null,
      querySelectorAll: () => [],
    };
    if (page !== "personas") return;
    const d = app.state.personaDrafts[app.state.personaSelection];
    const controls = ["name", "model", "prompt", "save", "activate", "discard"]
      .map(key => ({ value: d[key], disabled: false }));
    const error = { textContent: "" }, status = { textContent: "" };
    form = { error, elements: Object.assign(controls, { name: controls[0], model: controls[1], prompt: controls[2] }),
      querySelector: (key: string) => key === "#persona-error" ? error : status };
    bindPersonas(app);
  };
  app.render = () => visit(app.state.page);
  const notices: string[] = [];
  app.refreshStatus = async () => {};
  app.toast = (text: string) => notices.push(text);
  const created = { id: "three", name: draft.name, model: draft.model, prompt: draft.prompt, revision: "p3" };
  const success = () => Response.json({ persona: created, config: {
    ...config, revision: "revision-two", personas: [...config.personas, created],
  } });
  const first = deferred<Response>();
  const calls: any[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "/api/persona/config");
    calls.push(JSON.parse(String(init.body)));
    return calls.length === 1 ? first.promise : success();
  });
  const submit = () => form.onsubmit({ preventDefault() {}, submitter: { value: "save" } });
  visit("personas");
  visit("models");
  visit("personas");
  assert.equal(form.elements.prompt.value, draft.prompt);
  assert.equal(form.elements.prompt.disabled, false);
  const saving = submit();
  for (let i = 0; i < 2; i++) {
    visit("models");
    visit("personas");
    assert.ok(form.elements.every((el: any) => el.disabled));
    assert.equal(form.elements.prompt.value, "第一版正文 🐳");
    await submit();
  }
  assert.equal(calls.length, 1);
  const finish = async (response = success()) => {
    first.resolve(response);
    await saving;
  };
  return { app, get form() { return form; }, visit, finish, submit, calls, notices, draft };
}

test("a delayed creation locks the same draft on remount and completes once off-page", async t => {
  const page = await pendingPersona(t);
  page.visit("models");
  await page.finish();
  assert.equal(page.app.state.page, "models");
  page.visit("personas");
  assert.equal(page.app.state.personaSelection, "three");
  assert.equal(page.app.state.personaDrafts.new, undefined);
  assert.equal(page.app.state.personaDrafts.helper.prompt, "另一份未保存的草稿");
  assert.equal(page.app.state.config.activePersona, "whale");
  assert.equal(page.form.elements.prompt.disabled, false);
  page.form.elements.prompt.value += "\n创建完成后再补写";
  page.form.oninput();
  page.visit("models");
  page.visit("personas");
  assert.equal(page.form.elements.prompt.value, "第一版正文 🐳\n创建完成后再补写");
  assert.equal(page.calls.length, 1);
});

test("failed creation unlocks the remounted form with the original draft for explicit retry", async t => {
  const page = await pendingPersona(t);
  await page.finish(Response.json({ error: "模拟写入失败" }, { status: 500 }));
  assert.equal(page.form.error.textContent, "模拟写入失败");
  assert.ok(page.form.elements.every((el: any) => !el.disabled));
  assert.equal(page.app.state.personaDrafts.new, page.draft);
  assert.equal(page.calls.length, 1);
  await page.submit();
  assert.deepEqual(page.calls, [page.calls[0], page.calls[0]]);
  assert.equal(page.app.state.personaSelection, "three");
  assert.equal(page.form.elements.prompt.disabled, false);
});

test("status failure after creation does not re-open the draft or replace another editor", async t => {
  const page = await pendingPersona(t);
  page.app.refreshStatus = async () => { throw Error("模拟状态刷新失败"); };
  page.app.state.personaSelection = "helper";
  page.visit("personas");
  assert.equal(page.form.elements.prompt.disabled, false);
  page.form.elements.prompt.value += "，继续编辑";
  page.form.oninput();
  await page.finish();
  assert.match(page.notices.at(-1)!, /已保存.*刷新状态失败/);
  assert.equal(page.app.state.personaSelection, "helper");
  assert.equal(page.form.elements.prompt.value, "另一份未保存的草稿，继续编辑");
  assert.equal(page.app.state.personaDrafts.three.prompt, page.draft.prompt);
  assert.equal(page.app.state.personaDrafts.new, undefined);
  assert.equal(page.app.state.config.activePersona, "whale");
  assert.equal(page.calls.length, 1);
});

async function pendingActivation(t: TestContext, readConfig?: () => Response | Promise<Response>) {
  const { bindPersonas, renderPersonas } = await import(
    new URL("../core/ui/personas.js", import.meta.url).href
  );
  const app = uiFixture();
  const original = app.state.config;
  const activated = { ...original, activePersona: "helper", revision: "revision-two" };
  const messages = [{ role: "user", text: "原会话" }];
  Object.assign(app.state, {
    page: "personas",
    session: "keep-me",
    messages,
    personaSelection: "helper",
    personaDrafts: {
      whale: { name: "鲸鲸", prompt: "另一份未保存的草稿", dirty: true, configRevision: original.revision },
      helper: {
        name: "研究助手",
        model: "",
        prompt: "助手",
        revision: "r",
        configRevision: original.revision,
      },
    },
  });
  const elements: any = [
    { value: "研究助手" },
    { value: "" },
    { value: "助手" },
  ];
  elements.name = elements[0];
  elements.model = elements[1];
  elements.prompt = elements[2];
  const errorBox = { textContent: "" };
  const form: any = { elements, querySelector: (key: string) => key === "#persona-error" ? errorBox : { textContent: "" } };
  app.content = {
    querySelector: (key: string) =>
      key === "#persona-form" ? form : key === "[data-new-persona]" ? {} : null,
    querySelectorAll: () => [],
  };
  app.newSession = () =>
    assert.fail("activation must retain the current session");
  app.refreshStatus = async () => {};
  let html = "";
  app.render = () => { html = renderPersonas(app); };
  const notices: string[] = [], calls: string[] = [];
  app.toast = (text: string) => notices.push(text);
  const ack = deferred<Response>();
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push((init.method ?? "GET") + " " + url);
    if (url === "/api/model-config" && readConfig) return readConfig();
    assert.equal(url, "/api/persona/config");
    assert.equal(JSON.parse(String(init.body)).activate, true);
    return ack.promise;
  });
  bindPersonas(app);
  const saving = form.onsubmit({ preventDefault() {}, submitter: { value: "activate" } });
  const finish = async () => {
    ack.resolve(Response.json({ config: activated, persona: {
      id: "helper", name: "研究助手", model: null, prompt: "助手", revision: "r",
    } }));
    await saving;
    assert.equal(errorBox.textContent, "");
    assert.equal(app.state.session, "keep-me");
    assert.equal(app.state.messages, messages);
    assert.equal(calls.filter(c => c.startsWith("POST")).length, 1);
  };
  return { app, original, activated, finish, calls, notices, get html() { return html; } };
}

test("persona save-and-activate keeps the current session and messages", async t => {
  const page = await pendingActivation(t);
  await page.finish();
  assert.equal(page.app.state.config.activePersona, "helper");
  assert.match(page.notices.at(-1)!, /已启用「研究助手」/);
  assert.deepEqual(page.calls, ["POST /api/persona/config"]);
});

test("a late activation cannot undo another tab's confirmed switch back, even at the original revision", async t => {
  const page = await pendingActivation(t, () => Response.json(page.original));
  const { app, original } = page;
  const other = app.state.personaDrafts.whale;
  app.state.page = "models";
  app.state.config = structuredClone(original);
  app.state.page = "personas";
  app.render();
  assert.match(page.html, /当前聊天人格：<strong>鲸鲸/);
  await page.finish();
  assert.equal(app.state.config.activePersona, "whale");
  assert.match(page.html, /当前聊天人格：<strong>鲸鲸/);
  assert.match(page.html, /研究助手<\/strong><small>未启用/);
  assert.match(page.notices.at(-1)!, /当前聊天人格为「鲸鲸」/);
  assert.doesNotMatch(page.notices.join(""), /已启用「研究助手」/);
  assert.equal(app.state.personaDrafts.whale, other);
  assert.equal(other.dirty, true);
  assert.equal(app.state.personaDrafts.helper.configRevision, "revision-two");
  assert.match(page.html, /配置已有更新/);
  assert.deepEqual(page.calls, ["POST /api/persona/config", "GET /api/model-config"]);
});

test("a refresh before the write completes still shows the successful activation", async t => {
  const page = await pendingActivation(t, () => Response.json(page.activated));
  page.app.state.config = structuredClone(page.original);
  await page.finish();
  assert.equal(page.app.state.config.activePersona, "helper");
  assert.match(page.notices.at(-1)!, /已启用「研究助手」/);
});

test("status detecting another activation also reconciles an unrefreshed tab", async t => {
  const page = await pendingActivation(t, () => Response.json(page.original));
  page.app.refreshStatus = async () => { page.app.state.status = { persona: "whale" }; };
  await page.finish();
  assert.equal(page.app.state.config.activePersona, "whale");
  assert.match(page.notices.at(-1)!, /当前聊天人格为「鲸鲸」/);
});

test("an overlapping read cannot overwrite a newer config or a replacement editor", async t => {
  const reading = deferred<void>(), reply = deferred<Response>();
  const page = await pendingActivation(t, () => { reading.resolve(); return reply.promise; });
  const s = page.app.state;
  s.config = structuredClone(page.original);
  const edited = { ...s.personaDrafts.helper, prompt: "重新读取后补写", dirty: true };
  s.personaDrafts.helper = edited;
  const saving = page.finish();
  await reading.promise;
  const newer = { ...page.original, revision: "revision-three" };
  s.config = newer;
  reply.resolve(Response.json(page.activated));
  await saving;
  assert.equal(s.config, newer);
  assert.equal(s.personaDrafts.helper, edited);
  assert.match(page.html, /重新读取后补写/);
  assert.match(page.html, /配置已有更新/);
  assert.doesNotMatch(page.notices.join(""), /已启用「研究助手」/);
});

test("failed activation verification preserves refreshed config and never repeats the write", async t => {
  const page = await pendingActivation(t, () => Response.json({ error: "读取失败" }, { status: 503 }));
  const refreshed = structuredClone(page.original);
  page.app.state.config = refreshed;
  await page.finish();
  assert.equal(page.app.state.config, refreshed);
  assert.match(page.notices.at(-1)!, /已保存.*刷新.*失败/);
  assert.equal(page.app.state.personaSaving, false);
  assert.deepEqual(page.calls, ["POST /api/persona/config", "GET /api/model-config"]);
});

async function deletionPage(t: TestContext) {
  const { renderPersonas, bindPersonas } = await import(
    new URL("../core/ui/personas.js", import.meta.url).href
  );
  const app = uiFixture(), s = app.state, config = s.config;
  const messages = [{ role: "assistant", text: "原会话", personaName: "研究助手" }];
  const locks = {
    blocked: false,
    request: async (_key: string, _options: unknown, callback: (lock: unknown) => boolean) =>
      callback(locks.blocked ? null : {}),
  };
  const navigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  t.after(() => {
    if (navigator) Object.defineProperty(globalThis, "navigator", navigator);
    else Reflect.deleteProperty(globalThis, "navigator");
  });
  Object.defineProperty(globalThis, "navigator", { value: { locks }, configurable: true });
  const helper = { id: "helper", name: "研究助手", model: "chat-one", prompt: "助手", dirty: false,
    revision: "helper-original", configRevision: config.revision };
  Object.assign(s, {
    page: "personas", session: "keep-me", messages, personaSelection: "helper",
    personaDrafts: {
      helper,
      whale: { ...helper, id: "whale", name: "鲸鲸", prompt: "正在编辑", dirty: true, revision: "whale-original" },
      new: { name: "待创建", prompt: "旧草稿", dirty: true, configRevision: "older" },
    },
  });
  const calls: unknown[] = [], responses: (Response | Promise<Response>)[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "/api/persona/delete");
    assert.equal(init.method, "POST");
    calls.push(JSON.parse(String(init.body)));
    return responses.shift() ?? Response.json({ ...config, revision: "revision-two", personas: [config.personas[0]] });
  });
  let confirm: (() => Promise<void>) | undefined;
  let markup = "";
  app.dialog = (_title: string, body: string, submit: () => Promise<void>, _label: string, danger: boolean) => {
    assert.equal(danger, true);
    markup = body;
    confirm = submit;
  };
  app.toast = () => {};
  app.refreshStatus = async () => {};
  let click: (() => void) | undefined;
  app.render = () => {
    const html = renderPersonas(app);
    const tag = html.match(/<button\b[^>]*\bdata-delete-persona\b[^>]*>/)?.[0];
    if (tag) assert.match(tag, /\btype=["']button["']/);
    click = undefined;
    const button = {
      disabled: /\bdisabled\b/.test(tag ?? ""),
      addEventListener: (name: string, fn: () => void) => { if (name === "click") click = fn; },
    };
    const form = { elements: [button], querySelector: () => ({ textContent: "" }) };
    app.content = {
      querySelector: (key: string) => key === "#persona-form" ? form : key === "[data-new-persona]" ? {} :
        key === "[data-delete-persona]" && tag ? button : null,
      querySelectorAll: () => [],
    };
    bindPersonas(app);
    if (button.disabled) click = undefined;
    return tag;
  };
  const open = async () => {
    confirm = undefined;
    await click?.();
    return confirm as (() => Promise<void>) | undefined;
  };
  app.render();
  return { app, s, calls, responses, helper, messages, open, locks, get markup() { return markup; } };
}

test("persona deletion requires confirmation and preserves the chat and unrelated edits", async t => {
  const { s, open, calls, messages, helper } = await deletionPage(t);
  assert.ok(await open()); // Cancel by dismissing the dialog without submitting.
  assert.equal(calls.length, 0);
  assert.equal(s.personaDrafts.helper, helper);
  const confirm = await open();
  assert.ok(confirm);
  await confirm();
  assert.deepEqual(calls, [{ id: "helper", revision: "helper-original", configRevision: "revision-one", confirmed: true }]);
  assert.equal(s.config.activePersona, "whale");
  assert.equal(s.personaSelection, "whale");
  assert.deepEqual(s.config.personas.map((p: any) => p.id), ["whale"]);
  assert.equal(s.personaDrafts.helper, undefined);
  assert.equal(s.personaDrafts.whale.prompt, "正在编辑");
  assert.equal(s.personaDrafts.whale.dirty, true);
  assert.equal(s.personaDrafts.whale.configRevision, "revision-two");
  assert.equal(s.personaDrafts.whale.revision, "whale-original");
  assert.equal(s.personaDrafts.new.configRevision, "older");
  assert.equal(s.session, "keep-me");
  assert.equal(s.messages, messages);
  assert.equal(s.messages[0].text, "原会话");
});

test("a new, active or sole persona cannot be deleted from the editor", async t => {
  const { app, s, open, calls } = await deletionPage(t);
  s.personaSelection = "new";
  assert.equal(app.render(), undefined);
  s.personaSelection = "whale";
  s.personaDrafts.whale.dirty = false;
  app.render();
  assert.equal(await open(), undefined);
  s.config.personas = [s.config.personas[1]];
  s.config.activePersona = undefined;
  s.personaSelection = "helper";
  app.render();
  assert.equal(await open(), undefined);
  assert.equal(calls.length, 0);
});

test("an old deletion dialog cannot delete after navigation or a selection change", async t => {
  const { s, open, calls } = await deletionPage(t);
  const confirm = await open();
  assert.ok(confirm);
  s.page = "models";
  await assert.rejects(confirm);
  s.page = "personas";
  s.personaSelection = "whale";
  await assert.rejects(confirm);
  assert.equal(calls.length, 0);
});

test("failed deletion retains the editor and can be retried explicitly", async t => {
  const { s, open, responses, calls, helper } = await deletionPage(t);
  responses.push(Response.json({ error: "模拟写入失败" }, { status: 500 }));
  const confirm = await open();
  assert.ok(confirm);
  await assert.rejects(confirm, /模拟写入失败/);
  assert.equal(calls.length, 1);
  assert.equal(s.personaSelection, "helper");
  assert.equal(s.personaDrafts.helper, helper);
  assert.equal(s.config.revision, "revision-one");
  await confirm();
  assert.deepEqual(calls, [calls[0], calls[0]]);
  assert.equal(s.personaDrafts.helper, undefined);
});

test("late deletion does not take over a newly selected draft or clear a previous conflict", async t => {
  const { s, app, open, responses, calls } = await deletionPage(t);
  let release!: (response: Response) => void;
  responses.push(new Promise<Response>(resolve => { release = resolve; }));
  const confirm = await open();
  assert.ok(confirm);
  const deleting = confirm();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  s.personaSelection = "new";
  app.render();
  s.personaDrafts.new.prompt += "，继续写";
  release(Response.json({ ...s.config, revision: "revision-two", personas: [s.config.personas[0]] }));
  await deleting;
  assert.equal(s.personaSelection, "new");
  assert.equal(s.personaDrafts.new.prompt, "旧草稿，继续写");
  assert.equal(s.personaDrafts.new.configRevision, "older");
  assert.equal(s.personaDrafts.helper, undefined);
});

test("persona deletion blocks unsaved edits here and in another window at confirmation", async t => {
  const { s, helper, open, calls, locks } = await deletionPage(t);
  helper.dirty = true;
  assert.equal(await open(), undefined);
  helper.dirty = false;
  const confirm = await open();
  assert.ok(confirm);
  locks.blocked = true;
  await assert.rejects(confirm);
  locks.blocked = false;
  helper.dirty = true;
  await assert.rejects(confirm);
  assert.equal(calls.length, 0);
  assert.equal(s.personaDrafts.helper, helper);
});

test("the deletion dialog escapes the saved persona name", async t => {
  const page = await deletionPage(t);
  page.s.config.personas[1].name = page.helper.name = "A&B <img src=x>";
  page.app.render();
  assert.ok(await page.open());
  assert.match(page.markup, /A&amp;B &lt;img src=x&gt;/);
  assert.doesNotMatch(page.markup, /<img/);
  assert.equal(page.calls.length, 0);
});
