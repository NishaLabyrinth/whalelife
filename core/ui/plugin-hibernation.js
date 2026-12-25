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

// 闲置时间三档：跟随全局 / 出厂默认（插件在 plugin.yaml 里声明 idleMinutes）/ 自定义。
function idleControls(id, plugin, data) {
  const setting = data.idleMinutesByPlugin?.[id];
  const mode = setting?.mode === "custom" ? "custom" : setting?.mode === "plugin" ? "plugin" : "global";
  const pluginDefault = Number.isFinite(plugin.pluginIdleMinutes) ? plugin.pluginIdleMinutes : null;
  // 选过「出厂默认」但插件这份版本暂时没声明分钟：仍保留这一档、注明暂用全局，保存时不当成「跟随全局」删掉；
  // 插件恢复声明后原选择照旧生效。
  const pending = mode === "plugin" && pluginDefault === null;
  const options = [
    `<option value="global"${mode === "global" ? " selected" : ""}>跟随全局</option>`,
    ...(pluginDefault === null && !pending ? [] : [`<option value="plugin"${mode === "plugin" ? " selected" : ""}>${pending ? `出厂默认（暂用全局 ${e(data.idleMinutes)} 分钟）` : "出厂默认"}</option>`]),
    `<option value="custom"${mode === "custom" ? " selected" : ""}>自定义</option>`,
  ];
  const shown = mode === "custom" ? setting.idleMinutes : mode === "plugin" ? (pluginDefault ?? data.idleMinutes) : data.idleMinutes;
  return `<span class="hibernation-idle"><select name="idleMode:${e(id)}" data-hibernation-mode="${e(id)}" data-hibernation-default="${pluginDefault ?? ""}" aria-label="闲置时间">${options.join("")}</select>
    <span class="hibernation-minutes"><input type="number" min="1" max="1440" step="1" name="idleMinutesFor:${e(id)}" value="${e(shown)}" aria-label="自定义闲置分钟" title="自定义闲置分钟（1–1440）"${mode === "custom" ? "" : " disabled"}><span class="hibernation-unit">分</span></span></span>`;
}

function bindIdleModes(app) {
  const root = app.content.ownerDocument?.getElementById?.("plugin-hibernation-options");
  const selects = root?.querySelectorAll?.("select[data-hibernation-mode]");
  if (!selects?.length) return;
  const global = root.querySelector?.("input[name=idleMinutes]");
  const field = select => root.querySelector(`input[name="idleMinutesFor:${select.dataset.hibernationMode}"]`);
  // 本次在「自定义」里填过的数：切走再切回来还留着。
  const drafts = new Map();
  const sync = select => {
    const input = field(select);
    if (!input) return;
    input.disabled = select.value !== "custom";
    // 非自定义时，数字框显示这一档实际会用到的分钟：出厂默认取插件声明值（缺声明时暂用全局），跟随全局取全局框当前值。
    if (select.value === "plugin") input.value = select.dataset.hibernationDefault || (global?.value ?? "");
    else if (select.value === "global") input.value = global?.value ?? "";
    else if (drafts.has(select)) input.value = drafts.get(select);
  };
  for (const select of selects) {
    const input = field(select);
    // 已保存的自定义值先记进草稿：没改数字就切走再切回，不至于被全局值顶掉。
    if (input && select.value === "custom") drafts.set(select, input.value);
    input?.addEventListener?.("input", () => { if (select.value === "custom") drafts.set(select, input.value); });
    select.addEventListener("change", () => sync(select));
  }
  global?.addEventListener?.("input", () => {
    for (const select of selects) {
      const input = field(select);
      if (select.value === "global") {
        if (input) input.value = global.value;
      } else if (select.value === "plugin" && !select.dataset.hibernationDefault) {
        // 「出厂默认（暂用全局）」：数字框和那一档的文字都跟着全局框走，别停在打开时的旧值。
        if (input) input.value = global.value;
        const option = [...(select.options ?? [])].find?.(item => item.value === "plugin");
        if (option) option.textContent = `出厂默认（暂用全局 ${global.value} 分钟）`;
      }
    }
  });
}

// 搜索框：按插件名或 id 过滤候选行；被隐藏的行不卸载控件，表单里已填的内容照旧留用。
function bindFilter(app) {
  const root = app.content.ownerDocument?.getElementById?.("plugin-hibernation-options");
  const search = root?.querySelector?.("#plugin-hibernation-search");
  if (!search) return;
  const items = [...root.querySelectorAll(".hibernation-item")];
  const details = root.querySelector(".hibernation-unavailable");
  const noMatch = root.querySelector("#plugin-hibernation-nomatch");
  const apply = () => {
    const q = search.value.trim().toLowerCase();
    let shown = 0, inDetails = 0;
    for (const item of items) {
      const name = item.querySelector(".hibernation-name");
      const hit = !q || (name?.textContent || "").toLowerCase().includes(q);
      item.hidden = !hit;
      if (!hit) continue;
      shown++;
      if (details?.contains?.(item)) inDetails++;
    }
    if (details && q && inDetails > 0) details.open = true;
    if (noMatch) noMatch.hidden = !(q && shown === 0);
  };
  search.addEventListener("input", apply);
  // 搜索框在表单里，回车默认会提交整张表单；这里只当作确认筛选。
  search.addEventListener("keydown", event => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    apply();
  });
}

function settingsBody(data, names) {
  const choices = [], unavailable = [];
  const alwaysOn = new Set(data.alwaysOn);
  for (const plugin of data.plugins) {
    const { id, eligible, reason } = plugin;
    const name = names.get(id);
    const title = name && name !== id ? `${e(name)} <code>${e(id)}</code>` : e(id);
    if (eligible) {
      choices.push(`<div class="hibernation-item"><span class="hibernation-meta"><span class="hibernation-name">${title}</span><label class="hibernation-always"><input type="checkbox" name="alwaysOn" value="${e(id)}" ${alwaysOn.has(id) ? "checked" : ""}><span>保持常驻</span></label></span>${idleControls(id, plugin, data)}</div>`);
    } else {
      unavailable.push(`<div class="hibernation-item"><span class="hibernation-meta"><span class="hibernation-name">${title}</span><small class="pref-description">${e(reason || "当前不支持休眠")}</small></span></div>`);
    }
  }
  return `<fieldset id="plugin-hibernation-options">
    <label class="pref-row"><span><span class="pref-title">空闲时自动休眠</span>
      <span class="pref-description">仅释放支持休眠的插件进程。下次使用时自动唤醒，首次响应可能稍慢。已停用的插件不会被唤醒。</span></span>
      <input class="pref-toggle" type="checkbox" role="switch" name="enabled" ${data.enabled ? "checked" : ""}></label>
    <label class="pref-row"><span><span class="pref-title">闲置时间（分钟）</span><span class="pref-description">可填 1–1440 的整数，默认 5 分钟。</span></span>
      <input type="number" min="1" max="1440" step="1" name="idleMinutes" required value="${e(data.idleMinutes)}"></label>
    ${choices.length ? `<div class="hibernation-filter"><h3 class="pref-title">可休眠的插件</h3>
      <input type="search" id="plugin-hibernation-search" placeholder="搜索插件名或 id" aria-label="搜索插件（按名称或 id 过滤）" autocomplete="off"></div>
      <p class="pref-description">每个可休眠插件的闲置时间可选：跟随全局、出厂默认（插件自带的默认分钟）或自定义。勾「保持常驻」后，即使开启自动休眠也不会休眠。</p>
      <div class="hibernation-list">${choices.join("")}</div>` : '<p class="pref-description">当前没有可休眠的插件。</p>'}
    ${unavailable.length ? `<details class="hibernation-unavailable"><summary>暂不参与休眠（${unavailable.length}）</summary><div class="hibernation-list">${unavailable.join("")}</div></details>` : ""}
    ${choices.length ? '<p id="plugin-hibernation-nomatch" class="pref-description" hidden>没有匹配的插件。</p>' : ""}
    <p class="pref-description">内存为插件进程的常驻内存（RSS），不含外部程序。点击页面顶部刷新可更新读数。</p>
  </fieldset>`;
}

function openSettings(app, button, data) {
  const names = new Map(extensionPlugins(app.state.status).map(p => [p.id, p.name]));
  const editable = new Set(data.plugins.filter(p => p.eligible).map(p => p.id));
  const optionsRoot = () => app.content.ownerDocument?.getElementById?.("plugin-hibernation-options");
  // 校验失败的那一行可能被搜索框藏起来了：清掉筛选并聚焦，用户才看得到要改哪一格。
  const revealRow = id => {
    const root = optionsRoot();
    const search = root?.querySelector?.("#plugin-hibernation-search");
    if (search && search.value) {
      search.value = "";
      search.dispatchEvent?.(new Event("input", { bubbles: true }));
    }
    const input = root?.querySelector?.(`input[name="idleMinutesFor:${id}"]`);
    input?.focus?.();
    input?.select?.();
  };
  app.dialog("插件休眠", settingsBody(data, names), async form => {
    const idleMinutes = Number(form.get("idleMinutes"));
    if (!Number.isInteger(idleMinutes) || idleMinutes < 1 || idleMinutes > 1440)
      throw Error("请填写 1–1440 之间的整数分钟。");
    // 未安装、已停用或暂不支持休眠的插件没有可编辑项，原有偏好随版本一起提交。
    const alwaysOn = data.alwaysOn.filter(id => !editable.has(id));
    alwaysOn.push(...form.getAll("alwaysOn").filter(id => editable.has(id)));
    const idleMinutesByPlugin = {};
    for (const [id, setting] of Object.entries(data.idleMinutesByPlugin ?? {})) if (!editable.has(id)) idleMinutesByPlugin[id] = setting;
    for (const id of editable) {
      const mode = String(form.get(`idleMode:${id}`) || "global");
      if (mode === "plugin") idleMinutesByPlugin[id] = { mode: "plugin" };
      else if (mode === "custom") {
        const raw = form.get(`idleMinutesFor:${id}`);
        const minutes = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
          revealRow(id);
          throw Error(`「${names.get(id) || id}」的自定义闲置分钟须为 1–1440 之间的整数。`);
        }
        idleMinutesByPlugin[id] = { mode: "custom", idleMinutes: minutes };
      }
    }
    const options = app.content.ownerDocument.getElementById("plugin-hibernation-options");
    options.disabled = true;
    try {
      const saved = await api(endpoint, { revision: data.revision, enabled: form.has("enabled"), idleMinutes, alwaysOn, idleMinutesByPlugin });
      if (currentButton(app) === button) showSnapshot(app, button, saved);
      else if (currentButton(app)) void bindPluginHibernation(app);
      app.toast("插件休眠设置已保存");
    } finally {
      options.disabled = false;
    }
  });
  // 浏览器原生校验遇到被搜索隐藏的无效控件时只写一行控制台、点了保存没反应；改由提交回调统一校验并提示。
  const dialogForm = app.content.ownerDocument?.getElementById?.("dialog-form");
  if (dialogForm) dialogForm.noValidate = true;
  bindIdleModes(app);
  bindFilter(app);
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
