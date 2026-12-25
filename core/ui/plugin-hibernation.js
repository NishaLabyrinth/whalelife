/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { api, escapeHTML as e, extensionPlugins } from "./api.js";
import { icon } from "./icons.js";

const endpoint = "/api/plugin-hibernation";
const currentButton = app => app.content.querySelector?.("#plugin-hibernation-open");

export function pluginHibernationButton() {
  return `<button type="button" id="plugin-hibernation-open" class="btn small" aria-haspopup="dialog" disabled>${icon("sliders")}插件休眠</button>`;
}

function memoryLabel(plugin) {
  if (plugin?.state === "sleeping") return "内存已释放";
  if (plugin?.state === "inactive") return "内存 —";
  if (!Number.isFinite(plugin?.rssBytes) || plugin.rssBytes <= 0) return "内存暂无数据";
  return `内存 ${(plugin.rssBytes / 1048576).toFixed(1)} MiB`;
}

// 休眠只影响进程标记，不改变插件的启用状态和操作入口。
function showSnapshot(app, button, data) {
  const plugins = new Map(data.plugins.map(p => [p.id, p]));
  for (const node of app.content.querySelectorAll("[data-plugin-rss]")) {
    node.textContent = memoryLabel(plugins.get(node.dataset.pluginRss));
  }
  const labels = { sleeping: "休眠中", waking: "唤醒中", "sleeping-pending": "正在休眠", running: "运行中", inactive: "未运行" };
  for (const node of app.content.querySelectorAll("[data-plugin-process]")) {
    const state = plugins.get(node.dataset.pluginProcess)?.state;
    if (!state) continue;
    node.textContent = labels[state];
    node.className = "badge " + (state === "running" ? "green" : state === "inactive" ? "" : "purple");
  }
  button.innerHTML = `${icon("sliders")}插件休眠 · ${data.enabled ? "开" : "关"}`;
  button.disabled = false;
  button.onclick = () => openSettings(app, button, data);
}

function settingsBody(data, names) {
  const choices = [], unavailable = [];
  const alwaysOn = new Set(data.alwaysOn);
  for (const { id, eligible, reason } of data.plugins) {
    const name = names.get(id);
    const title = name && name !== id ? `${e(name)} <code>${e(id)}</code>` : e(id);
    if (eligible) {
      choices.push(`<label class="hibernation-item"><input type="checkbox" name="alwaysOn" value="${e(id)}" ${alwaysOn.has(id) ? "checked" : ""}><span>${title}</span></label>`);
    } else {
      unavailable.push(`<div class="hibernation-item"><span>${title}<small class="pref-description">${e(reason || "当前不支持休眠")}</small></span></div>`);
    }
  }
  return `<fieldset id="plugin-hibernation-options">
    <label class="pref-row"><span><span class="pref-title">空闲时自动休眠</span>
      <span class="pref-description">仅释放支持休眠的插件进程。下次使用时自动唤醒，首次响应可能稍慢。已停用的插件不会被唤醒。</span></span>
      <input class="pref-toggle" type="checkbox" role="switch" name="enabled" ${data.enabled ? "checked" : ""}></label>
    <label class="pref-row"><span><span class="pref-title">闲置时间（分钟）</span><span class="pref-description">可填 1–1440 的整数，默认 5 分钟。</span></span>
      <input type="number" min="1" max="1440" step="1" name="idleMinutes" required value="${e(data.idleMinutes)}"></label>
    ${choices.length ? `<h3 class="pref-title">保持常驻</h3><p class="pref-description">勾选后，即使开启自动休眠，这些插件也会保持运行。</p>
      <div class="hibernation-list">${choices.join("")}</div>` : '<p class="pref-description">当前没有可休眠的插件。</p>'}
    ${unavailable.length ? `<details><summary>暂不参与休眠（${unavailable.length}）</summary><div class="hibernation-list">${unavailable.join("")}</div></details>` : ""}
    <p class="pref-description">内存为插件进程的常驻内存（RSS），不含外部程序。点击页面顶部刷新可更新读数。</p>
  </fieldset>`;
}

function openSettings(app, button, data) {
  const names = new Map(extensionPlugins(app.state.status).map(p => [p.id, p.name]));
  const editable = new Set(data.plugins.filter(p => p.eligible).map(p => p.id));
  app.dialog("插件休眠", settingsBody(data, names), async form => {
    const idleMinutes = Number(form.get("idleMinutes"));
    if (!Number.isInteger(idleMinutes) || idleMinutes < 1 || idleMinutes > 1440)
      throw Error("请填写 1–1440 之间的整数分钟。");
    // 未安装、已停用或暂不支持休眠的插件没有可编辑项，原有偏好随版本一起提交。
    const alwaysOn = data.alwaysOn.filter(id => !editable.has(id));
    alwaysOn.push(...form.getAll("alwaysOn").filter(id => editable.has(id)));
    const options = app.content.ownerDocument.getElementById("plugin-hibernation-options");
    options.disabled = true;
    try {
      const saved = await api(endpoint, { revision: data.revision, enabled: form.has("enabled"), idleMinutes, alwaysOn });
      if (currentButton(app) === button) showSnapshot(app, button, saved);
      else if (currentButton(app)) void bindPluginHibernation(app);
      app.toast("插件休眠设置已保存");
    } finally {
      options.disabled = false;
    }
  });
}

// 只在进入或刷新插件页时读取。迟到的响应不能覆盖重新进入的页面或已打开的表单。
const reads = new WeakMap();
export async function bindPluginHibernation(app) {
  const button = currentButton(app);
  if (!button) return;
  const read = Symbol();
  reads.set(button, read);
  const current = () => currentButton(app) === button && reads.get(button) === read;
  button.disabled = true;
  try {
    const data = await api(endpoint);
    if (current()) showSnapshot(app, button, data);
  } catch (error) {
    if (!current()) return;
    if (error.status === 404) { button.hidden = true; return; }
    button.textContent = "重试读取休眠和内存";
    button.disabled = false;
    button.onclick = () => bindPluginHibernation(app);
  }
}
