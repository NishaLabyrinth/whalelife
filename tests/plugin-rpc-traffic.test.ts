/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test, type TestContext } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { promisify } from "node:util";
import { MessageChannel } from "node:worker_threads";
import { PluginRPC } from "../core/plugin-rpc.ts";

type Packet = Record<string, any>;

function pair(t: TestContext) {
  const faults: Error[] = [], packets: Packet[] = [];
  let host: PluginRPC, plugin: PluginRPC;
  const options = { timeout: 2000, onFault(error: Error) { faults.push(error); } };
  const relay = (to: PluginRPC, packet: Packet) => {
    // Bound even a regression that otherwise starves timers with microtasks.
    if (packets.length === 2000) {
      faults.push(Error("unbounded RPC exchange"));
      host.close(); plugin.close();
      return;
    }
    packets.push(packet);
    queueMicrotask(() => to.receive(packet));
  };
  host = new PluginRPC({ ...options, side: "host", transport: { send: p => relay(plugin, p) } });
  plugin = new PluginRPC({ ...options, side: "plugin", transport: { send: p => relay(host, p) } });
  t.after(() => { host.close(); plugin.close(); assert.deepEqual(faults, []); });
  return { host, plugin, packets, mirrors: () => packets.filter(p => p.type === "mirrors") };
}

test("fulfilled and rejected service fields settle without feeding back into synchronization", async t => {
  const { host, plugin, packets } = pair(t);
  // A class with a getter also exercises unconditional mirror publication.
  class Service {
    ready = Promise.resolve("ready");
    get state() { return { ready: this.ready }; }
    nested = [Promise.reject(Error("failed"))];
  }
  const service = new Service();
  plugin.publish(service);
  const remote = host.decode(plugin.encode(service));
  assert.equal(remote.ready, remote.state.ready);
  await assert.rejects(remote.nested[0], /failed/);
  assert.equal(await remote.ready, "ready");
  await tick();
  assert.ok(packets.length < 50);
  const count = packets.length;
  await tick();
  assert.equal(packets.length, count);
  assert.equal((host as any).pending.size, 0);
  assert.equal((plugin as any).promises.size, 0);
});

test("a service may finish initialization by resolving its ready field to itself", async t => {
  const { host, plugin, packets } = pair(t);
  const service: any = { state: "loading" };
  service.ready = Promise.resolve().then(() => {
    service.state = "active";
    return service;
  });
  plugin.publish(service);
  const remote = host.decode(plugin.encode(service));
  assert.equal(await remote.ready, remote);
  assert.equal(remote.state, "active");
  await tick();
  assert.equal(await remote.ready, remote);
  assert.ok(packets.length < 10);
  assert.equal((host as any).pending.size, 0);
  assert.equal((plugin as any).promises.size, 0);
});

test("an ordinary RPC result can resolve to its former wrapper after removing the pending field", async t => {
  const { host, plugin } = pair(t);
  plugin.bind("service", {
    create() {
      const item: any = { state: "starting" };
      item.ready = tick().then(() => { delete item.ready; item.state = "done"; return item; });
      return item;
    },
  });
  const item = await host.call("service", "create");
  assert.deepEqual(await item.ready, { state: "done" });
  const cycle: any = {};
  cycle.self = cycle;
  assert.throws(() => plugin.encode(cycle), /cycle/);
});

test("a replaced row returns its final contents to old waiters without overwriting its replacement", async t => {
  const { host, plugin } = pair(t);
  for (const ok of [true, false]) {
    let finish!: (value: any) => void;
    const ready = new Promise((resolve, reject) => { finish = ok ? resolve : reject; });
    const row: any = { state: "old", ready };
    const service = { row };
    plugin.publish(service);
    const remote = host.decode(plugin.encode(service));
    plugin.flush();
    await tick();
    const held = remote.row, waiting = held.ready;
    service.row = { state: "new" };
    plugin.flush();
    await tick();
    delete row.ready;
    row.state = "done";
    finish(row);
    const value = await waiting.then((result: any) => { assert.ok(ok); return result; },
      (error: any) => { assert.ok(!ok); return error; });
    assert.equal(value, held);
    assert.deepEqual(value, { state: "done" });
    assert.deepEqual(remote.row, { state: "new" });
  }
});

test("an already settled field can be nested twice in another async response", async t => {
  const { host, plugin } = pair(t);
  const item: any = { data: "value" };
  item.ready = Promise.resolve(item);
  plugin.bind("provider", {
    first() { return item; },
    async again() { return { first: item.ready, second: item.ready }; },
    async nested(first: boolean) { return first ? { item, ref: item.ready } : { ref: item.ready, item }; },
  });
  const first = await host.call("provider", "first");
  const value = await first.ready;
  assert.equal(await value.ready, value);
  await tick();
  const next = await host.call("provider", "again");
  assert.equal(next.first, next.second);
  const returned = await next.first;
  assert.equal(returned.data, "value");
  assert.equal(returned.ready, next.first);
  for (const order of [true, false]) {
    const nested = await host.call("provider", "nested", [order]);
    assert.equal(nested.item.ready, nested.ref);
    assert.equal((await nested.ref).data, "value");
    await tick();
  }
});

test("concurrent publications of a pending field share settlement but a later publication gets a fresh reply", async t => {
  const { host, plugin, packets } = pair(t);
  let finish!: (value: string) => void;
  const cached = new Promise<string>(resolve => { finish = resolve; });
  const copies = Array.from({ length: 64 }, () => host.decode(plugin.encode({ ready: cached })).ready);
  assert.ok(copies.every(field => field === copies[0]));
  finish("delivered");
  assert.deepEqual(await Promise.all(copies), Array(64).fill("delivered"));
  await tick();
  assert.equal(packets.filter(packet => packet.type === "settled").length, 1);
  assert.equal(await host.decode(plugin.encode(cached)), "delivered");
  await tick();
  assert.equal(packets.filter(packet => packet.type === "settled").length, 2);
  assert.equal((plugin as any).subscriptions.size, 0);
});

test("a refresh that discovers the next async class field publishes its final state before settlement", async t => {
  const { host, plugin } = pair(t);
  class Service {
    state = "idle";
    first?: Promise<string>;
    next?: Promise<string>;
    get label() { return this.state; }
    restart() {
      this.first = tick().then(() => {
        delete this.first;
        this.state = "loading";
        this.next = tick().then(() => { delete this.next; this.state = "ready"; return "second"; });
        return "first";
      });
    }
  }
  const service = new Service();
  plugin.publish(service);
  const remote = host.decode(plugin.encode(service));
  plugin.flush();
  await tick();
  await remote.restart();
  assert.equal(await remote.first, "first");
  assert.equal(remote.state, "loading");
  assert.equal(await remote.next, "second");
  assert.equal(remote.state, "ready");
  assert.equal(remote.label, "ready");
  assert.ok(!("next" in remote));
});

test("a late getter result cannot revert the current state or replace a newer pending field", async t => {
  const { host, plugin } = pair(t);
  let complete!: (value: unknown) => void, finish!: (value: unknown) => void;
  let gate = new Promise(resolve => { complete = resolve; });
  class Service {
    state = "initial";
    get view() { return { state: this.state, ready: gate }; }
  }
  const service = new Service();
  plugin.publish(service);
  const remote = host.decode(plugin.encode(service));
  const first = remote.view.ready;
  service.state = "second";
  gate = new Promise(resolve => { finish = resolve; });
  plugin.flush();
  await tick();
  const second = remote.view.ready;
  assert.notEqual(first, second);
  complete(service);
  assert.equal(await first, remote);
  assert.equal(remote.view.state, "second");
  assert.equal(remote.view.ready, second);
  service.state = "finished";
  finish(service);
  assert.equal(await second, remote);
  assert.equal(remote.view.state, "finished");
});

test("shared, computed and mutually referring ready fields stop sending after settlement", async t => {
  const { host, plugin, packets } = pair(t);
  class Computed { get ready(): Promise<this> { return Promise.resolve(this); } }
  const computed = new Computed();
  const left: any = {}, right: any = {};
  left.a = Promise.resolve(left);
  left.b = Promise.resolve(left);
  left.other = Promise.resolve(right);
  right.other = Promise.resolve(left);
  for (const service of [left, right, computed]) plugin.publish(service);
  const a = host.decode(plugin.encode(left)), b = host.decode(plugin.encode(right));
  const c = host.decode(plugin.encode(computed));
  plugin.flush();
  assert.equal(await a.a, a);
  assert.equal(await a.b, a);
  assert.equal(await a.other, b);
  assert.equal(await b.other, a);
  assert.equal(await c.ready, c);
  await tick();
  const count = packets.length;
  await tick();
  assert.ok(count < 200, `unexpected traffic: ${count} packets`);
  assert.equal(packets.length, count);
  assert.equal((host as any).pending.size, 0);
  assert.equal((plugin as any).promises.size, 0);
});

test("a getter's recursive promise does not replace other results under the same getter", async t => {
  const { host, plugin, packets } = pair(t);
  class Service {
    get slot() {
      const owner = this, self = Promise.resolve(owner);
      return { a: [self, self], b: [Promise.resolve("other")], error: Promise.reject(Error("expected")),
        "child.ready": Promise.resolve("literal"), child: { get ready() { return Promise.resolve(owner); } } };
    }
  }
  const service = new Service();
  plugin.publish(service);
  const remote = host.decode(plugin.encode(service));
  await tick();
  const slot = remote.slot;
  assert.equal(slot.a[0], slot.a[1]);
  assert.equal(await slot.a[0], remote);
  assert.equal(await slot.b[0], "other");
  assert.equal(await slot.child.ready, remote);
  assert.equal(await slot["child.ready"], "literal");
  await assert.rejects(slot.error, /expected/);
  const count = packets.length;
  assert.ok(count < 120, `recursive getter traffic: ${count} packets`);
  await tick();
  assert.equal(packets.length, count);
  assert.equal((host as any).pending.size, 0);
});

test("unsettled promises do not retain RPC envelopes and a collected row can be returned in full", async () => {
  const script = `
    import assert from "node:assert/strict";
    import { PluginRPC } from ${JSON.stringify(new URL("../core/plugin-rpc.ts", import.meta.url).href)};
    const options = { timeout: 8000, onFault: assert.fail };
    const host = new PluginRPC({ ...options, side: "host", transport: { send: p => queueMicrotask(() => plugin.receive(p)) } });
    const plugin = new PluginRPC({ ...options, side: "plugin", transport: { send: p => queueMicrotask(() => host.receive(p)) } });
    const tick = () => new Promise(setImmediate);
    const collect = async () => { for (let i = 0; i < 10; i++) { await tick(); global.gc(); } };
    const pending = Promise.withResolvers(), refs = [];
    plugin.bind("service", { create() {
      const value = { data: new Uint8Array(8192), pending: pending.promise };
      refs.push(new WeakRef(value));
      return value;
    } });
    for (let i = 0; i < 32; i++) await host.call("service", "create");
    const deferred = Promise.withResolvers(), row = { ready: deferred.promise, state: "old" }, service = { row };
    plugin.publish(service);
    const remote = host.decode(plugin.encode(service));
    plugin.flush();
    await tick();
    const old = new WeakRef(remote.row), wait = remote.row.ready;
    service.row = { state: "new" };
    plugin.flush();
    await collect();
    assert.equal(old.deref(), undefined);
    delete row.ready; row.state = "finished"; deferred.resolve(row);
    const result = await wait;
    const live = () => refs.filter(ref => ref.deref()).length;
    const before = live();
    host.close(); plugin.close();
    await collect();
    const after = live();
    pending.resolve();
    assert.deepEqual({ before, after }, { before: 0, after: 0 });
    assert.deepEqual(result, { state: "finished" });
  `;
  await promisify(execFile)(process.execPath, ["--expose-gc", "--input-type=module", "-e", script],
    { timeout: 15000, windowsHide: true });
});

test("replacing a ready field sends the final state before its new promise settles", async t => {
  const { host, plugin, packets } = pair(t);
  for (const computed of [false, true]) {
    const service: any = {
      state: "ready",
      restart() {
        this.state = "loading";
        this.ready = tick().then(() => { this.state = "loaded"; return this; });
      },
    };
    if (computed) Object.defineProperty(service, "label", { enumerable: true, get: () => service.state });
    plugin.publish(service);
    const remote = host.decode(plugin.encode(service));
    plugin.flush();
    await remote.restart();
    assert.equal(remote.state, "loading");
    assert.equal(await remote.ready, remote);
    assert.equal(remote.state, "loaded");
    if (computed) assert.equal(remote.label, "loaded");
    await tick();
    const before = packets.length;
    await tick();
    assert.equal(packets.length, before);
  }
});

test("a field resolving to another service updates its snapshot even when the change is later reverted", async t => {
  const { host, plugin } = pair(t);
  const first = { row: { index: 1 } };
  const other: any = {
    restart() {
      this.ready = tick().then(() => { first.row.index = 2; return first.row; });
    },
  };
  plugin.publish(first);
  plugin.publish(other);
  const held = host.decode(plugin.encode(first)).row;
  const remote = host.decode(plugin.encode(other));
  plugin.flush();
  await remote.restart();
  assert.equal(await remote.ready, held);
  assert.equal(held.index, 2);
  first.row.index = 1;
  plugin.flush();
  await tick();
  assert.equal(held.index, 1);
});

test("a computed field returning a fresh promise on every read cannot keep the transport busy", async t => {
  const { host, plugin, packets } = pair(t);
  class Service { get ready() { return Promise.resolve("ready"); } }
  const service = new Service();
  plugin.publish(service);
  const remote = host.decode(plugin.encode(service));
  assert.equal(await remote.ready, "ready");
  await tick();
  assert.equal(await remote.ready, "ready");
  const count = packets.length;
  assert.ok(count < 20);
  await tick();
  assert.equal(packets.length, count);
});

test("unchanged public data stays local while sync, async and failed methods publish changes before return", async t => {
  const { host, plugin, mirrors } = pair(t);
  const service = {
    rows: Array.from({ length: 100 }, (_, id) => ({ id })),
    noop() {}, async idle() {}, read() { return this.rows[0]; }, async readLater() { return this.rows[0]; },
    set(id: number) { this.rows[0].id = id; },
    async update() { await tick(); this.set(101); },
    async fail() { await tick(); this.set(102); throw Error("failed after update"); },
  };
  plugin.publish(service);
  plugin.publish({ unrelated: true });
  const remote = host.decode(plugin.encode(service));
  plugin.flush();
  await tick();
  const held = remote.rows[0];
  const baseline = mirrors().length;
  for (let i = 0; i < 100; i++) { await remote.noop(); await remote.idle(); }
  for (let i = 0; i < 5; i++) {
    assert.equal(await remote.read(), held);
    assert.equal(await remote.readLater(), held);
  }
  assert.equal(mirrors().length, baseline);
  await remote.set(100);
  assert.equal(held.id, 100);
  await remote.update();
  assert.equal(held.id, 101);
  await assert.rejects(remote.fail(), /failed after update/);
  assert.equal(held.id, 102);
  assert.equal(mirrors().length, baseline + 3);
  for (const packet of mirrors().slice(baseline)) assert.equal(packet.values.length, 1);
});

test("mirror comparisons handle identity, sharing, cycles, sparse arrays and out-of-band changes", async t => {
  const { host, plugin, mirrors } = pair(t);
  const first = { n: 1 };
  const state: any = { one: first, two: first, list: [], remove: true };
  state.self = state;
  plugin.publish(state);
  const remote = host.decode(plugin.encode(state));
  plugin.flush();
  await tick();
  assert.equal(remote.one, remote.two);
  assert.equal(remote.self, remote);
  state.two = { n: 1 };
  state.list.length = 4;
  delete state.remove;
  plugin.flush();
  await tick();
  assert.notEqual(remote.one, remote.two);
  assert.equal(remote.list.length, 4);
  assert.equal("remove" in remote, false);
  first.n = 9;
  host.decode(plugin.encode(first));
  assert.equal(remote.one.n, 9);
  first.n = 1;
  plugin.flush();
  await tick();
  assert.equal(remote.one.n, 1);
  assert.equal(mirrors().length, 3);
});

test("an arriving reply between the empty queue check and wait cannot miss the wakeup", t => {
  const { port1, port2 } = new MessageChannel();
  const wake = new Int32Array(new SharedArrayBuffer(4));
  let id = "", time = 0, sent = 0;
  t.mock.method(performance, "now", () => time);
  const peer = new PluginRPC({ side: "plugin", port: port2, wake, timeout: 2000,
    onFault: assert.fail, transport: { send(packet) {
      if (packet.type === "request") id = packet.id;
      if (packet.type !== "pulse") return;
      sent++;
      port1.postMessage({ type: "reply", id, sync: true, ok: true, value: { kind: "scalar", value: 42 } });
      Atomics.add(wake, 0, 1);
      Atomics.notify(wake, 0);
    } },
  });
  t.after(() => { peer.close(); port1.close(); port2.close(); });
  const original = Atomics.wait;
  const waits: number[] = [];
  t.mock.method(Atomics, "wait", (_array: Int32Array, _index: number, count: number, ms: number) => {
    waits.push(ms);
    assert.equal(original(wake, 0, count, 0), "not-equal");
    return "not-equal";
  });
  time = 500;
  assert.equal((peer as any).sync("get", "service", { key: "value" }), 42);
  assert.deepEqual(waits, [500]);
  assert.equal(peer.pulse(), 500);
  assert.equal(sent, 1, "returning to the worker timer must not double-send");
});

test("sync waits use the next shared heartbeat or the call deadline instead of polling", t => {
  const { port1, port2 } = new MessageChannel();
  const wake = new Int32Array(new SharedArrayBuffer(4));
  const waits: number[] = [], pulses: number[] = [], faults: Error[] = [];
  let time = 0;
  t.mock.method(performance, "now", () => time);
  const peer = new PluginRPC({ side: "plugin", port: port2, wake, timeout: 470, heartbeatIntervalMs: 200,
    onFault: e => faults.push(e), transport: { send(packet) { if (packet.type === "pulse") pulses.push(time); } },
  });
  t.after(() => { peer.close(); port1.close(); port2.close(); });
  t.mock.method(Atomics, "wait", (_array: Int32Array, _index: number, _count: number, ms: number) => {
    assert.ok(waits.length < 5);
    waits.push(ms); time += ms;
    return "timed-out";
  });
  time = 50;
  assert.throws(() => (peer as any).sync("get", "service", { key: "value" }), /插件接口等待超时/);
  assert.deepEqual(waits, [150, 200, 120]);
  assert.deepEqual(pulses, [200, 400]);
  assert.equal(faults.length, 1);
});
