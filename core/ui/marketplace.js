/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { api, escapeHTML as e } from "./api.js";
import { icon } from "./icons.js";
import { clearCompletedUpdate } from "./plugin-updates.js";

// Capture the console tab key before loading any plugin frames. Never put it in
// application state, form fields, URLs or the plugin-facing API.
const tab = (() => {
  const meta = globalThis.document?.querySelector?.('meta[name="wl-market-tab"]');
  if (!meta?.content || !meta.remove) return;
  const value = meta.content;
  meta.remove();
  if (/^[0-9a-f]{32}$/.test(value)) return value;
})();

const endpoint = "/api/marketplace";
const actions = { install: "安装", update: "更新", enable: "启用", reuse: "沿用" };
const states = { pending: "待确认", running: "执行中", applied: "已完成", declined: "已拒绝", expired: "已过期", failed: "失败" };
const policy = enabled => enabled === true ? "允许自动执行" : "每次确认";
const pending = row => row.status === "pending" && row.expiresAt > Date.now();
const status = row => row.status === "pending" && !pending(row) ? "已过期" : states[row.status] || "状态未知";
const requester = (row, plugins) => {
  const name = plugins.find(p => p.id === row.plugin && p.version === row.pluginVersion)?.name;
  return `<bdi>${e(name || row.plugin)}</bdi> ${name ? `<code>${e(row.plugin)}</code> ` : ""}v${e(row.pluginVersion)}`;
};
const target = row => `${e(actions[row.action])} <strong><bdi>${e(row.name)}</bdi></strong> v${e(row.version)} · ${row.source === "official" ? "官方" : "社区"} · <code>${e(row.id)}</code>`;

export function marketplaceButton() {
  return `<button type="button" class="btn small" data-marketplace-toggle aria-expanded="false" aria-controls="marketplace-panel">
    ${icon("lock")}AI 商店权限<span data-marketplace-count aria-live="polite"></span></button>`;
}

function requestRow(row, plugins) {
  const review = pending(row);
  return `<div class="marketplace-row">
    <div>${target(row)}<small>申请方 · ${requester(row, plugins)}</small>
      ${review ? `<small>请在 ${e(new Date(row.expiresAt).toLocaleString())} 前处理</small>`
        : row.message ? `<small>${e(row.message)}</small>` : ""}</div>
    ${review ? `<div class="row">
      <button type="button" class="btn small" data-marketplace-decline="${e(row.requestId)}">拒绝</button>
      <button type="button" class="btn small tonal" data-marketplace-review="${e(row.requestId)}">查看并确认</button>
    </div>` : `<span class="badge ${row.status === "applied" ? "green" : row.status === "failed" ? "red" : ""}">${e(status(row))}</span>`}
  </div>`;
}

function permissionDialog(plugin) {
  const field = (key, name) => `<label class="form-field"><span>${name}</span><select name="${key}">
    <option value="confirm">每次确认</option><option value="allow"${plugin[key] === true ? " selected" : ""}>允许自动执行</option>
  </select></label>`;
  return `<div class="marketplace-dialog">
    <p>发起申请的插件 · <strong><bdi>${e(plugin.name)}</bdi></strong> v${e(plugin.version)} <code>${e(plugin.id)}</code></p>
    <div class="form-row">${field("install", "自主安装")}${field("update", "自主更新")}</div>
    <p>允许后，该插件可代表 AI 操作商店中已审核的插件。安装会运行新插件及所需依赖，更新可能重启插件。</p>
    <p>两项权限分开生效。未授权的依赖变更、重新启用已停用的插件仍需确认。申请方升级后需重新授权。</p></div>`;
}

function reviewDialog(row, plugins, approve) {
  const steps = row.steps.map(step => `<li>${e(actions[step.action])} <strong><bdi>${e(step.name)}</bdi></strong>
    v${e(step.version)} <code>${e(step.id)}</code></li>`).join("");
  return `<div class="marketplace-dialog">
    <p>申请方 · ${requester(row, plugins)}</p><p>${target(row)}</p>
    ${approve ? `<ol>${steps}</ol><p>安装会启用新插件，更新可能重启插件。只批准上面这次操作，保留原有权限设置。</p>`
      : "<p>拒绝后不会执行本次操作，保留原有权限设置。</p>"}</div>`;
}

export function bindMarketplace(app) {
  const toggle = app.content.querySelector?.("[data-marketplace-toggle]");
  if (!toggle) return;
  const panel = app.content.querySelector("#marketplace-panel");
  const current = () => app.authenticated !== false && app.state.page === "plugins" &&
    app.content.querySelector("#marketplace-panel") === panel;
  const count = toggle.querySelector("[data-marketplace-count]");
  const get = selector => panel.querySelector(selector);
  let data, reading = false;

  function paint(error = "") {
    if (!current()) return;
    const plugins = data?.plugins || [], rows = data?.requests || [];
    const waiting = rows.filter(pending);
    const history = rows.filter(row => !pending(row));
    const selected = plugins.find(p => p.id === app.marketplacePlugin) || plugins[0];
    count.textContent = waiting.length ? waiting.length + " 待确认" : "";
    panel.hidden = !app.marketplaceOpen;
    toggle.setAttribute("aria-expanded", String(!panel.hidden));
    panel.innerHTML = `<div class="marketplace-row"><h3>AI 商店申请</h3>
      <button type="button" class="btn small link" data-marketplace-refresh${reading ? " disabled" : ""}>${icon("refresh")}刷新</button></div>
      ${error ? `<p class="form-error" role="alert">${e(error)}</p>` : reading ? '<p class="muted" role="status">正在读取申请…</p>' : `
        ${waiting.map(row => requestRow(row, plugins)).join("") || '<p class="muted">暂无待确认申请</p>'}
        ${selected ? `<div class="marketplace-row">
          <label>发起申请的插件<select data-marketplace-plugin>${plugins.map(p =>
            `<option value="${e(p.id)}"${p.id === selected.id ? " selected" : ""}>${e(p.name)} · ${e(p.id)} · v${e(p.version)}</option>`).join("")}</select></label>
          <div class="marketplace-summary"><small>自主安装 · ${policy(selected.install)}</small>
          <small>自主更新 · ${policy(selected.update)}</small></div>
          <button type="button" class="btn small" data-marketplace-edit>设置权限</button></div>`
          : '<p class="muted">启用可代 AI 浏览商店的插件后，可在这里设置安装和更新权限。</p>'}
        ${history.length ? `<details><summary>最近申请 · ${history.length}</summary>${history.map(row => requestRow(row, plugins)).join("")}</details>` : ""}
      `}`;
    get("[data-marketplace-refresh]").onclick = read;
    if (reading || error) return;
    if (selected) {
      get("[data-marketplace-plugin]").onchange = event => {
        app.marketplacePlugin = event.target.value;
        paint();
        get("[data-marketplace-plugin]")?.focus();
      };
      get("[data-marketplace-edit]").onclick = event => show(event, selected);
    }
    for (const button of panel.querySelectorAll("[data-marketplace-review], [data-marketplace-decline]")) {
      const { marketplaceReview, marketplaceDecline } = button.dataset;
      const row = waiting.find(r => r.requestId === (marketplaceReview ?? marketplaceDecline));
      if (row) button.onclick = event => show(event, null, row, marketplaceReview !== undefined);
    }
  }

  async function read() {
    if (reading || !current()) return;
    reading = true;
    paint();
    let error = "";
    try { data = await api(endpoint); }
    catch (err) { data = null; error = "读取商店申请失败，请刷新重试。" + err.message; }
    finally { reading = false; }
    paint(error);
  }

  function show(event, plugin, row, approve) {
    if (!event.isTrusted || window !== window.top || !current() || panel.hidden || reading) return;
    if (!tab) return app.toast("请刷新主干控制台后再设置权限或处理申请。", true);
    const snapshot = data;
    const formTitle = plugin ? "AI 商店权限" : approve ? "确认商店操作" : "拒绝这次申请？";
    let clicked = false, submitted = false;
    app.dialog(formTitle, plugin ? permissionDialog(plugin) : reviewDialog(row, data.plugins, approve), async form => {
      if (!clicked || submitted || !current() || panel.hidden || reading || data !== snapshot ||
          (row && !pending(row))) throw Error("申请或页面已变化，请关闭弹窗后刷新。");
      clicked = false;
      submitted = true;
      const input = plugin ? { revision: snapshot.revision, plugin: plugin.id, version: plugin.version,
        install: form.get("install") === "allow", update: form.get("update") === "allow" }
        : { requestId: row.requestId, approve };
      try {
        data = await api(endpoint + (plugin ? "/settings" : "/decide"), { ...input, tab });
      } catch (err) {
        if (current()) void read();
        throw Error(err.message + " 请关闭弹窗，核对最新状态。");
      }
      if (!current()) return;
      paint();
      if (plugin) return app.toast("AI 商店权限已保存");
      const result = data.requests.find(r => r.requestId === row.requestId);
      if (!result) return app.toast("未获取到处理结果，请刷新查看。", true);
      app.toast(result.message || status(result), ["expired", "failed"].includes(result.status));
      if (result.status === "applied") {
        if (row.action === "update") clearCompletedUpdate(app, row.id, row.source);
        app.officialRead = app.communityManageSnapshot = app.communityRead = null;
        app.state.communityManaged = app.state.communityPlugins = null;
        try { await app.refreshStatus(); }
        catch { return app.toast("操作已完成，请手动刷新插件列表。", true); }
        if (current()) app.render();
      }
    }, plugin ? "保存权限" : approve ? "仅允许这一次" : "确认拒绝", !plugin && !approve);
    const button = panel.ownerDocument.querySelector("#dialog-form [type=submit]");
    button.addEventListener("click", ev => { clicked = ev.isTrusted; });
  }

  toggle.onclick = () => {
    app.marketplaceOpen = !app.marketplaceOpen;
    paint();
    if (app.marketplaceOpen) void read();
  };
  void read();
}
