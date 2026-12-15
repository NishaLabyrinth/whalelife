/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { boot } from "../core/index.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

test("isolated plugin presets require login, make no automatic requests and leave saved connections independent", async t => {
  const root = await temporaryDirectory("whale-presets-");
  const requests: unknown[] = [];
  const gateway = createServer((req, res) => {
    requests.push([req.method, req.url, req.headers.authorization]);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "demo-a" }, { id: "demo-b" }] }));
  });
  t.after(() => gateway[Symbol.asyncDispose]());
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  const address = gateway.address();
  assert.ok(address && typeof address === "object");
  const preset = {
    id: "gateway", label: "测试网关", types: ["chat", "embedding"], protocol: "openai-compatible",
    baseUrl: `http://127.0.0.1:${address.port}/v1`, mark: "M", note: "仅供测试",
  };
  const dir = join(root, "plugins/probe");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "plugin.yaml"), "id: probe\nname: Preset probe\nversion: 1.0.0\ndescription: Test only\n");
  await writeFile(join(dir, "index.ts"), `export function apply(ctx) {
    const remove = ctx.modelPresets?.register(${JSON.stringify(preset)});
    if (typeof remove !== "function") throw Error("missing preset disposer");
    ctx.provide("probe", { pid: () => process.pid, remove: () => remove() });
  }`);
  await mkdir(join(root, "config"));
  const file = join(root, "config/config.json");
  await writeFile(join(root, "a.md"), "测试人格");
  await writeFile(file, JSON.stringify({
    log: { level: "error" }, web: { host: "127.0.0.1", port: 0, password: "synthetic", open_browser_on_start: false },
    providers: [{ id: "existing", name: "已有连接", base_url: "https://unused.invalid/v1", api_key: "existing-key" }],
    models: [{ id: "old", name: "已有模型", provider: "existing", type: "chat", model: "old", enabled: true }],
    model_bindings: { chat: "old" }, personas: { a: { file: "a.md", model: "old", permission: "ask" } },
    channels: { web: { persona: "a", permission: "ask" } }, memory: { root: "memory" },
  }));

  const app = await boot(root);
  t.after(() => app.close());
  const probe = () => app.runtime.services.get("probe")!.value;
  assert.equal(app.runtime.records.get("probe")?.status, "active");
  assert.notEqual(await probe().pid(), process.pid);
  const base = `http://127.0.0.1:${app.web.server.address().port}/api`;
  assert.equal((await fetch(base + "/model-config/presets")).status, 401);
  const login = await fetch(base + "/login", { method: "POST", body: JSON.stringify({ password: "synthetic" }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const request = async (path = "", body?: unknown) => {
    const response = await fetch(base + "/model-config" + path, {
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  };
  const initial = await request();
  const expected = { presets: [{ owner: "probe", ...preset }] };
  const listing = await request("/presets");
  assert.deepEqual(listing, expected);
  assert.deepEqual(requests, []);

  const [selected] = listing.presets;
  const provider = {
    id: "new-connection", name: selected.label, protocol: selected.protocol, base_url: selected.baseUrl,
    enabled: true, api_key: "user-entered-key", timeout_seconds: 30, proxy_url: "",
  };
  const { models } = await request("/models/draft", { provider });
  assert.deepEqual(models, ["demo-a", "demo-b"]);
  assert.deepEqual(await request(), initial);
  const saved = await request("", {
    revision: initial.revision, providers: [...initial.providers, provider], bindings: initial.bindings,
    personaModels: { a: "old" },
    models: [...initial.models, ...models.map((id: string) => ({
      id, name: id, provider: provider.id, type: "chat", model: id, enabled: true, parameters: {},
    }))],
  });
  assert.equal(saved.models.length, 3);
  assert.deepEqual(saved.bindings, initial.bindings);
  assert.doesNotMatch(JSON.stringify(saved), /existing-key|user-entered-key/);
  const disk = await readFile(file, "utf8");
  assert.deepEqual(JSON.parse(disk).providers.map((p: any) => p.api_key), ["existing-key", "user-entered-key"]);

  await app.runtime.action("probe", "stop");
  assert.deepEqual(await request("/presets"), { presets: [] });
  assert.deepEqual(await request(), saved);
  await app.runtime.action("probe", "start");
  await app.runtime.action("probe", "reload");
  assert.deepEqual(await request("/presets"), expected);
  await probe().remove();
  assert.deepEqual(await request("/presets"), { presets: [] });
  assert.equal(await readFile(file, "utf8"), disk);
  assert.deepEqual(requests, [["GET", "/v1/models", "Bearer user-entered-key"]]);
});
