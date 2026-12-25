/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { api, escapeHTML as e } from "./api.js";
import { icon } from "./icons.js";

const actions = { install: "安装", update: "更新", uninstall: "卸载" };
const phases = { preparing: "正在准备", downloading: "正在下载", verifying: "正在校验", rollback: "正在回滚" };
// Escape can close a native dialog while leaving its form in the DOM.
const slot = "[data-package-progress]:not(dialog:not([open]) *)";

function size(bytes) {
  if (bytes < 1024) return Math.floor(bytes) + " B";
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + " KB";
  if (bytes < 1024 ** 3) return (bytes / 1024 ** 2).toFixed(1) + " MB";
  return (bytes / 1024 ** 3).toFixed(2) + " GB";
}

export function progressMarkup(progress) {
  const { name, id, action, phase, receivedBytes, totalBytes, bytesPerSecond } = progress;
  const transfer = phase === "downloading";
  const total = Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : 0;
  const received = Math.max(0, Number(receivedBytes) || 0);
  const speed = Math.max(0, Number(bytesPerSecond) || 0);
  const percent = transfer && total ? Math.min(100, Math.floor(received / total * 100)) : null;
  const stage = phases[phase] || "正在" + (actions[action] || "处理");
  const label = e(stage + " " + (name || id));
  const stats = transfer
    ? `<span class="package-transfer">${size(received)}${total ? " / " + size(total) : ""}<b>${size(speed)}/s</b></span>`
    : "";
  return `<span class="package-progress-icon" aria-hidden="true">${icon(transfer ? "download" : "cube")}</span>
    <strong title="${label}">${label}</strong>${stats}
    ${percent === null ? "" : `<span class="package-percent">${percent}%</span>`}
    <progress aria-label="${label}" max="100"${percent === null ? "" : ` value="${percent}"`}></progress>`;
}

// One local read per visible console, even when a confirmation, store and management page coexist.
// Progress updates never fetch the catalog or rebuild the cards and their search/focus state.
export function watchPackageProgress(app, onBusyChange, onRemoteFinish) {
  const doc = app.content?.ownerDocument;
  if (!doc?.querySelector?.(slot)) return;
  if (app.packageMonitor) return app.packageMonitor.visit();
  const state = app.state;
  const rendered = new WeakMap();
  let timer, request, local;
  function draw() {
    const progress = state.packageProgress;
    const html = progress ? progressMarkup(progress) : "";
    for (const el of doc.querySelectorAll(slot)) {
      el.hidden = !progress;
      if (rendered.get(el) !== html) {
        el.innerHTML = html;
        rendered.set(el, html);
      }
    }
  }

  function cancel() {
    clearTimeout(timer);
    request?.abort();
    request = null;
  }

  function visible() {
    return !doc.hidden && app.authenticated !== false && !!doc.querySelector(slot);
  }

  async function sample() {
    clearTimeout(timer);
    if (request || !visible()) return;
    const controller = request = new AbortController();
    try {
      const { active } = await api("/api/plugin-packages/progress", undefined,
        AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]));
      if (controller !== request || active === undefined) return;
      const before = state.packageProgress;
      if (active?.id) {
        state.packageProgress = active;
        if (!local) state.officialBusy = active.id;
        draw();
        if (before?.id !== active.id || before?.action !== active.action) onBusyChange();
      } else if (before && !local) {
        state.packageProgress = null;
        draw();
        await onRemoteFinish(before);
      }
    } catch {
      // The original POST owns success and rollback. A missed sample is not an install failure.
    } finally {
      if (controller === request) {
        request = null;
        if (visible()) timer = setTimeout(sample, state.packageProgress ? 750 : 4000);
      }
    }
  }

  function visit() {
    draw();
    void sample();
  }
  doc.addEventListener("visibilitychange", visit);
  app.packageMonitor = {
    visit,
    start(plugin) {
      cancel();
      local = true;
      state.packageProgress = { id: plugin.id, name: plugin.name, action: plugin.action, phase: "preparing" };
      visit();
    },
    finish() {
      cancel();
      local = false;
      state.packageProgress = null;
      draw();
      if (visible()) timer = setTimeout(sample, 4000);
    },
    dispose() {
      cancel();
      doc.removeEventListener("visibilitychange", visit);
      state.packageProgress = state.officialBusy = app.packageMonitor = null;
      draw();
    },
  };
  visit();
}
