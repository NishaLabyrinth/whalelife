/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { connect, type AddressInfo } from "node:net";
import { setImmediate } from "node:timers/promises";
import { startWeb } from "../core/web.ts";

function gate() {
  let open!: () => void;
  const promise = new Promise<void>(resolve => { open = resolve; });
  return { open, promise };
}

async function overview(t: TestContext, count: number) {
  const pending = Array.from({ length: count }, gate);
  const started = gate();
  let calls = 0;
  const hostUpdates = { async view() {
    const index = calls++;
    if (calls === count) started.open();
    await pending[index].promise;
    return { phase: "restarting", index };
  } };
  const web = await startWeb({ web: { port: 0 } }, { channels: {}, logger: { info() {} }, hostUpdates }, {});
  t.after(async () => {
    for (const p of pending) p.open();
    web.server.closeAllConnections();
    if (web.server.listening) await web.close();
  });
  web.server.keepAliveTimeout = 60_000;
  const host = "127.0.0.1", port = (web.server.address() as AddressInfo).port;
  const login = await fetch("http://" + host + ":" + port + "/api/login", { method: "POST", body: "{}" });
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  await login.arrayBuffer();
  const socket = connect({ host, port });
  t.after(() => { socket.destroy(); });
  await once(socket, "connect");
  let raw = "";
  socket.setEncoding("utf8").on("data", chunk => { raw += chunk; });
  const done = once(socket, "end");
  const poll = "GET /api/host-update HTTP/1.1\r\nHost: " + host + ":" + port +
    "\r\nCookie: " + cookie + "\r\nConnection: keep-alive\r\n\r\n";
  socket.write(poll.repeat(count));
  await started.promise;
  const closed = web.close();
  await setImmediate();
  assert.equal(web.server.listening, false);
  return { pending, calls: () => calls, async pollAgain() {
    const received = once(web.server, "request");
    socket.write(poll);
    await received;
  }, async result() {
    await Promise.all([closed, done]);
    return raw;
  } };
}

test("概览页状态查询在停机后才完成时，返回完整响应并主动关闭长连接", { timeout: 5000 }, async t => {
  const page = await overview(t, 1);
  page.pending[0].open();
  const raw = await page.result();
  assert.match(raw, /^HTTP\/1\.1 200 /);
  assert.match(raw, /\{"phase":"restarting","index":0\}\r\n0\r\n\r\n$/);
});

test("关闭中保留同一连接上已接收的所有响应，并阻止后续轮询续期", { timeout: 5000 }, async t => {
  const page = await overview(t, 2);
  await page.pollAgain();
  page.pending[0].open();
  await setImmediate();
  page.pending[1].open();
  const raw = await page.result();
  assert.equal(page.calls(), 2);
  assert.deepEqual(raw.match(/HTTP\/1\.1 \d+/g), ["HTTP/1.1 200", "HTTP/1.1 200", "HTTP/1.1 403"]);
  assert.match(raw, /"index":0[\s\S]*"index":1[\s\S]*Connection: close/i);
});

test("浏览器预连接和只发送部分请求头的连接不会拖住控制台关闭", { timeout: 5000 }, async t => {
  const web = await startWeb({ web: { port: 0 } }, { channels: {}, logger: { info() {} } }, {});
  t.after(async () => { if (web.server.listening) await web.close(); });
  const port = (web.server.address() as AddressInfo).port;
  for (const partial of ["", "GET /api/status HTTP/1.1\r\nHos"]) {
    const accepted = once(web.server, "connection");
    const socket = connect(port, "127.0.0.1");
    t.after(() => { socket.destroy(); });
    await once(socket, "connect");
    const [peer] = await accepted;
    if (partial) {
      const received = once(peer, "data");
      socket.write(partial);
      await received;
    }
  }
  await web.close();
});
