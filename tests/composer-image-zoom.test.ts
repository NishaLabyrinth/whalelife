/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// 回归：粘贴进聊天输入框、还没发出去的图片（待发缩略图）也要能点开放大看。
// installImageZoom 的点击选择器原只认 .bubble img / .messages img；
// 待发区在 #composer-images（在 form 里，不在 #messages 里），点上去没反应。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const raw = fs.readFileSync(path.join(here, "..", "core", "ui", "app.js"), "utf8");

/** 从 app.js 里抠出 installImageZoom 这个函数，单独放进沙盒跑。 */
function zoomSource(): string {
  const start = raw.indexOf("function installImageZoom()");
  assert.ok(start >= 0, "没找到 installImageZoom");
  const end = raw.indexOf("\n}", start);
  assert.ok(end > start, "没找到 installImageZoom 的结尾");
  return raw.slice(start, end + 2) + "\nglobalThis.__installZoom = installImageZoom;";
}

type FakeNode = {
  tag: string;
  classes: string[];
  parent: FakeNode | null;
  src?: string;
  children?: FakeNode[];
  closest(selector: string): FakeNode | null;
};

function makeNode(tag: string, classes: string[] = [], parent: any = null): FakeNode {
  const node: any = { tag, classes, parent };
  node.closest = (selector: string) => closest(node, selector);
  if (parent) parent.children = [...(parent.children || []), node];
  return node;
}

function simple(node: FakeNode, part: string): boolean {
  const match = /^([a-z]+)?((?:\.[\w-]+)*)$/i.exec(part.trim());
  if (!match) return false;
  if (match[1] && node.tag !== match[1].toLowerCase()) return false;
  return match[2]
    .split(".")
    .filter(Boolean)
    .every((name) => node.classes.includes(name));
}

function matches(node: FakeNode, selector: string): boolean {
  return selector.split(",").some((branch) => {
    const parts = branch.trim().split(/\s+/);
    if (!simple(node, parts[parts.length - 1])) return false;
    let left = parts.length - 2;
    for (let parent = node.parent; parent && left >= 0; parent = parent.parent) {
      if (simple(parent, parts[left])) left -= 1;
    }
    return left < 0;
  });
}

function closest(node: FakeNode, selector: string): FakeNode | null {
  for (let cur: FakeNode | null = node; cur; cur = cur.parent) if (matches(cur, selector)) return cur;
  return null;
}

function boot() {
  const zoomImg = { src: "" };
  const box: any = {
    className: "",
    hidden: true,
    innerHTML: "",
    querySelector: (sel: string) => (sel === "img" ? zoomImg : null),
  };
  const listeners: Record<string, ((evt: any) => void)[]> = {};
  const document = {
    createElement: () => box,
    body: { appendChild() {} },
    addEventListener: (type: string, fn: (evt: any) => void) => {
      (listeners[type] ||= []).push(fn);
    },
  };
  const sandbox: Record<string, any> = { document };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(zoomSource(), sandbox, { filename: "app.js" });
  assert.equal(typeof sandbox.__installZoom, "function");
  sandbox.__installZoom();
  return { box, zoomImg, listeners };
}

function click(listeners: Record<string, ((evt: any) => void)[]>, target: FakeNode) {
  let prevented = false;
  for (const fn of listeners.click || []) fn({ target, preventDefault: () => (prevented = true) });
  return prevented;
}

test("待发区的图片点得开：点待发缩略图就放大", () => {
  const { box, zoomImg, listeners } = boot();
  const strip = makeNode("div", ["composer-images"]);
  const figure = makeNode("figure", ["pending-image"], strip);
  const img = makeNode("img", [], figure);
  img.src = "data:image/png;base64,PENDING";
  assert.equal(box.hidden, true);
  assert.equal(click(listeners, img), true);
  assert.equal(box.hidden, false, "点了待发图片应该放大");
  assert.equal(zoomImg.src, img.src);
});

test("待发图上的移除按钮不该触发放大", () => {
  const { box, listeners } = boot();
  const strip = makeNode("div", ["composer-images"]);
  const figure = makeNode("figure", ["pending-image"], strip);
  makeNode("img", [], figure);
  const drop = makeNode("button", [], figure);
  click(listeners, drop);
  assert.equal(box.hidden, true, "点 × 只该移除，不该开放大层");
});

test("已发出去的气泡里的图片照旧能放大", () => {
  const { box, zoomImg, listeners } = boot();
  const messages = makeNode("div", ["messages"]);
  const bubble = makeNode("div", ["bubble"], messages);
  const img = makeNode("img", [], bubble);
  img.src = "data:image/png;base64,SENT";
  click(listeners, img);
  assert.equal(box.hidden, false);
  assert.equal(zoomImg.src, img.src);
});

test("点无关节点不开放大层", () => {
  const { box, listeners } = boot();
  const strip = makeNode("div", ["composer-images"]);
  const span = makeNode("span", [], strip);
  click(listeners, span);
  assert.equal(box.hidden, true);
});
