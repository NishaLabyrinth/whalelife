/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { BlockList, isIP, type AddressInfo, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { consoleBrowserUrl } from "./console-browser.ts";

const local = "127.0.0.1";
const wildcard = (host: string) => host === "0.0.0.0" || host === "::";
const loopback = (host: string) => host === "::1" || host === "localhost" || (isIP(host) === 4 && host.startsWith("127."));
const failure = (message: string, status = 400) => Object.assign(Error(message), { status });

type Settings = { host: string; lan_enabled: boolean; lan_address?: string; password: string };
type ConfigStore = {
  snapshot(): { revision: string };
  setConsoleAccess(revision: string, settings: Settings, expected: Settings): Promise<{ revision: string }>;
};
type Listener = { server: Server; address: AddressInfo; sockets: Set<Socket> };

function interfaces() {
  return Object.entries(networkInterfaces()).flatMap(([name, entries]) => (entries ?? [])
    .filter(ip => !ip.internal && !loopback(ip.address) && !wildcard(ip.address) &&
      !ip.address.includes("%") && !(ip.family === "IPv6" && ip.scopeid))
    .map(({ address, cidr }) => ({ name, address, cidr })));
}

function target(s: Settings) {
  if (!s.lan_enabled) return;
  return s.lan_address || (!loopback(s.host) ? s.host : undefined);
}

export class ConsoleAccess {
  private settings: Settings;
  private port: number;
  private models: ConfigStore;
  private makeServer: () => Server;
  private revoke: () => void;
  private listInterfaces: typeof interfaces;
  private listeners = new Map<string, Listener>();
  private admitted = new WeakSet<Socket>();
  private pendingResponses = new WeakMap<Socket, number>();
  private queue: Promise<unknown> = Promise.resolve();
  private stopping = false;
  private warning = "";

  constructor(web: Partial<Settings> & { port?: number }, models: ConfigStore, makeServer: () => Server,
      revoke: () => void, listInterfaces = interfaces) {
    this.settings = { host: web.host ?? local, lan_enabled: web.lan_enabled === true,
      lan_address: web.lan_address, password: String(web.password ?? "") };
    this.port = web.port ?? 9270;
    this.models = models;
    this.makeServer = makeServer;
    this.revoke = revoke;
    this.listInterfaces = listInterfaces;
  }

  get password() { return this.settings.password; }

  get server() {
    // For legacy wildcard hosts the same socket accepts both local and LAN connections.
    return (this.listeners.get(local) ?? this.listeners.values().next().value)!.server;
  }

  get localUrl() { return consoleBrowserUrl(this.server.address())!; }

  private async listen(host: string, port = this.port) {
    if (this.listeners.has(host)) return;
    const server = this.makeServer();
    const sockets = new Set<Socket>();
    // server.close() only reaps sockets idle at that instant. A status poll
    // finishing later would otherwise let the old console keep polling forever.
    server.prependListener("request", ({ socket }, response) => {
      if (this.stopping) response.setHeader("Connection", "close");
      this.pendingResponses.set(socket, (this.pendingResponses.get(socket) ?? 0) + 1);
      response.once("finish", () => {
        // Pipelined requests may still have responses queued behind this one.
        const remaining = this.pendingResponses.get(socket)! - 1;
        if (remaining) this.pendingResponses.set(socket, remaining);
        else {
          this.pendingResponses.delete(socket);
          if (this.stopping && !socket.writableEnded) socket.destroySoon();
        }
      });
    });
    server.on("connection", socket => {
      sockets.add(socket);
      this.admitted.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address() as AddressInfo;
    if (!this.port) this.port = address.port;
    this.listeners.set(host, { server, address, sockets });
  }

  private retire(host: string, response?: ServerResponse) {
    const listener = this.listeners.get(host)!;
    this.listeners.delete(host);
    const closed = new Promise<void>(resolve => listener.server.close(() => resolve()));
    for (const socket of listener.sockets) {
      this.admitted.delete(socket);
      if (response?.socket === socket) {
        // The phone turning LAN off should still receive the result of its own save.
        response.setHeader("Connection", "close");
      } else socket.destroy();
    }
    return closed;
  }

  private async reconcile(response?: ServerResponse) {
    const lan = target(this.settings);
    const localHost = loopback(this.settings.host) ? this.settings.host : local;
    let hosts = [localHost];
    if (lan) {
      // Before the access editor a concrete web.host needed only its own port.
      hosts = wildcard(lan) ? [lan] : this.settings.lan_address ? [localHost, lan] : [lan, localHost];
    }
    for (const host of this.listeners.keys()) if (!hosts.includes(host)) void this.retire(host, response);
    this.warning = "";
    for (const host of hosts) {
      try {
        if (host === this.settings.lan_address && !this.listInterfaces().some(entry => entry.address === host)) {
          if (this.listeners.has(host)) void this.retire(host, response);
          throw Error("这张网卡当前没有所选地址");
        }
        await this.listen(host);
      } catch (error: any) {
        if (host === lan) {
          this.warning = `局域网地址 ${host} 未能监听（${error.code ?? error.message}）。可从本机选择网卡后重新保存。`;
        } else if (error.code === "EADDRINUSE" && (response || (lan && this.listeners.has(lan)))) {
          await this.listen(host, 0);
        } else throw error;
      }
    }
    if (!this.listeners.size) await this.listen(local);
    const localListener = this.listeners.get(localHost);
    if (localListener && localListener.address.port !== this.port)
      this.warning += `本机端口 ${this.port} 已被占用，本次使用 ${this.localUrl}。`;
  }

  async start() {
    if (!this.settings.lan_enabled && !loopback(this.settings.host))
      throw Error("局域网监听需开启 lan_enabled");
    try { await this.reconcile(); }
    catch (error) {
      await Promise.all([...this.listeners.keys()].map(host => this.retire(host)));
      throw error;
    }
    return this.warning;
  }

  view(revision = this.models.snapshot().revision) {
    const options = this.listInterfaces();
    const lan = target(this.settings);
    const listener = lan ? this.listeners.get(lan) : undefined;
    const addresses = listener ? options.filter(({ address }) => address === listener.address.address ||
      (wildcard(listener.address.address) && (listener.address.family === "IPv6" || isIP(address) === 4))) : [];
    let warning = this.warning;
    if (!warning && this.settings.lan_enabled && !lan)
      warning = "当前只监听本机回环地址。已有端口转发可继续使用，也可选择一张网卡直接连接。";
    if (!warning && lan && !addresses.length)
      warning = "当前网卡没有可显示的局域网地址。可从本机重新选择网卡。";
    return { revision, lanEnabled: this.settings.lan_enabled,
      address: this.settings.lan_address ?? (lan && !wildcard(lan) ? listener?.address.address ?? lan : ""),
      interfaces: options.map(({ name, address }) => ({ name, address })), localUrl: this.localUrl, hasPassword: Boolean(this.password),
      lanUrls: [...new Set(addresses.map(({ address }) => consoleBrowserUrl({ address, port: this.port })!))],
      ...(warning && { warning }) };
  }

  allows(req: IncomingMessage) {
    if (this.stopping || !this.admitted.has(req.socket) || !req.headers.host) return false;
    try {
      const authority = new URL("http://" + req.headers.host);
      if (authority.host !== req.headers.host.toLowerCase() && authority.host + ":80" !== req.headers.host.toLowerCase()) return false;
      if (req.headers.origin && req.headers.origin !== authority.origin) return false;
      let hostname = authority.hostname.replace(/^\[|\]$/g, "");
      const actual = req.socket.localAddress?.replace(/^::ffff:/, "");
      if (actual && actual === this.settings.lan_address && !this.password) {
        const peer = req.socket.remoteAddress?.replace(/^::ffff:/, "");
        if (peer !== actual) {
          const cidr = this.listInterfaces().find(ip => ip.address === actual)?.cidr;
          const prefix = Number(cidr?.split("/")[1]);
          if (!peer || !Number.isInteger(prefix) || prefix < 1) return false;
          const family = isIP(actual) === 6 ? "ipv6" : "ipv4";
          const subnet = new BlockList();
          subnet.addSubnet(actual, prefix, family);
          if (!subnet.check(peer, family)) return false;
        }
      }
      if (hostname === "localhost") hostname = actual && loopback(actual) ? actual : "";
      if (hostname === actual && Number(authority.port || 80) === req.socket.localPort) return true;
      const legacy = this.settings.lan_enabled && !this.settings.lan_address;
      // Existing password-protected forwards may use a custom name or translated port.
      if (legacy && this.password) return true;
      if (legacy && (hostname === this.settings.host && !wildcard(hostname) ||
          isIP(hostname) && this.listInterfaces().some(ip => ip.address === hostname))) return true;
      return false;
    } catch { return false; }
  }

  update(input: any, response: ServerResponse, authenticated: () => boolean) {
    const operation = this.queue.then(async () => {
      if (this.stopping || !authenticated()) throw failure("请重新登录后保存。", 401);
      if (!input || typeof input.revision !== "string" ||
          Object.keys(input).some(key => !["revision", "address", "lanEnabled", "password"].includes(key)) ||
          (input.address !== undefined && typeof input.address !== "string") ||
          (input.lanEnabled !== undefined && typeof input.lanEnabled !== "boolean") ||
          (input.password !== undefined && typeof input.password !== "string"))
        throw failure("控制台访问设置格式无效。");
      if (this.models.snapshot().revision !== input.revision) throw failure("配置已变化，请刷新后重试。", 409);
      const next = { ...this.settings };
      if (input.lanEnabled !== undefined) next.lan_enabled = input.lanEnabled;
      if (input.password !== undefined) next.password = input.password;
      if (input.address !== undefined && input.address !== "") {
        if (!this.listInterfaces().some(ip => ip.address === input.address) &&
            !(next.lan_address === input.address && !next.lan_enabled))
          throw failure("所选地址不在本机可用网卡中，请刷新后重新选择。");
        next.host = local;
        next.lan_address = input.address;
      }
      if (!next.lan_enabled && !loopback(next.host)) next.host = local;
      if (next.lan_enabled && !this.settings.lan_enabled && !target(next))
        throw failure("请选择用于局域网访问的本机网卡地址。");
      const saved = await this.models.setConsoleAccess(input.revision, next, this.settings);
      const passwordChanged = this.password !== next.password;
      this.settings = next;
      if (passwordChanged) this.revoke();
      await this.reconcile(response);
      return { ...this.view(saved.revision), passwordChanged };
    });
    this.queue = operation.catch(() => {});
    return operation;
  }

  async close(force: boolean) {
    this.stopping = true;
    await this.queue;
    await Promise.all([...this.listeners.values()].map(({ server, sockets }) => {
      const closed = new Promise<void>(resolve => server.close(() => resolve()));
      // Include partial HTTP headers and browser preconnects with no request yet.
      for (const socket of sockets) {
        if (force || !this.pendingResponses.has(socket)) socket.destroy();
      }
      return closed;
    }));
  }
}
