/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { test, type TestContext } from "node:test";
import { WebSocket } from "ws";
import { Logger } from "../core/logger.ts";
import { startWeb } from "../core/web.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

async function fixture(t: TestContext) {
  const logger = new Logger(await temporaryDirectory("whale-log-socket-"));
  const app = await startWeb(
    { web: { host: "127.0.0.1", port: 0 }, providers: [], channels: { web: { persona: "sample" } } },
    {
      logger,
      memory: { status: async () => ({ files: 0, bytes: 0 }) },
      channels: { web: async (_id: string, text: string, chunk: (value: string) => void) => chunk(text) },
    },
    { list: () => [] },
  );
  t.after(() => app.close());
  const address = app.server.address();
  assert.ok(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port;
  const login = await fetch(base + "/api/login", { method: "POST", body: "{}" });
  assert.equal(login.status, 200);
  const headers = { Cookie: login.headers.get("set-cookie")!.split(";")[0] };
  async function connect(kind: "logs" | "chat") {
    const connected = once(app.wss, "connection");
    const client = new WebSocket(base.replace("http:", "ws:") + "/ws/" + kind, { headers });
    t.after(() => client.terminate());
    const [[server]] = await Promise.all([connected, once(client, "open")]);
    return { client, server: server as WebSocket };
  }
  return { app, logger, connect, status: () => fetch(base + "/api/status", { headers }) };
}

test("a log socket error detaches only that subscriber, leaving HTTP, chat and other logs usable", { timeout: 10000 }, async t => {
  const { logger, connect, status } = await fixture(t);
  const first = await connect("logs");
  const second = await connect("logs");
  const chat = await connect("chat");
  assert.equal(logger.listenerCount("line"), 2);
  const closed = once(first.client, "close");
  const before = logger.lines.length;
  const failedSend = t.mock.method(first.server, "send", () => assert.fail("sent to failed subscriber"));
  const failure = Error("synthetic socket error");
  assert.doesNotThrow(() => first.server.emit("error", failure));
  assert.doesNotThrow(() => first.server.emit("error", failure));
  assert.equal(logger.listenerCount("line"), 1);
  assert.equal(logger.lines.length, before + 1);
  assert.equal(failedSend.mock.callCount(), 0);
  await closed;
  const nextLine = new Promise<void>(resolve => second.client.on("message", raw => {
    if (JSON.parse(raw.toString()).line.includes("after-disconnect")) resolve();
  }));
  logger.info("after-disconnect");
  await nextLine;
  assert.equal((await status()).status, 200);
  const message = new Promise<void>(resolve => chat.client.on("message", raw => {
    const data = JSON.parse(raw.toString());
    if (data.type === "chunk" && data.text === "sample") resolve();
  }));
  chat.client.send(JSON.stringify({ session: "sample", text: "sample" }));
  await message;
  const normalClose = once(second.server, "close");
  const count = logger.lines.length;
  second.client.close();
  await normalClose;
  assert.equal(logger.listenerCount("line"), 0);
  assert.equal(logger.lines.length, count);
});

test("log replay and live send failures do not leave a subscriber or reenter it", { timeout: 10000 }, async t => {
  const { app, logger, connect } = await fixture(t);
  // Fail the first replay write deterministically, independent of network timing.
  const replay = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN,
    send() { throw Error("synthetic failed replay"); },
    terminate: t.mock.fn(),
  });
  assert.doesNotThrow(() => app.wss.emit("connection", replay, { url: "/ws/logs" }));
  assert.equal(replay.terminate.mock.callCount(), 1);
  assert.equal(logger.listenerCount("line"), 0);
  const live = await connect("logs");
  const closed = once(live.client, "close");
  const send = t.mock.method(live.server, "send", (_data: string, done: (error: Error) => void) => {
    queueMicrotask(() => done(Error("synthetic write error")));
  });
  logger.info("synthetic write");
  await closed;
  assert.equal(send.mock.callCount(), 1);
  assert.equal(logger.listenerCount("line"), 0);
});
