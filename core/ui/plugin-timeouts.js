/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { api, escapeHTML as e, extensionPlugins } from "./api.js";
import { icon } from "./icons.js";

export function pluginTimeoutsButton() {
  return `<button type="button" class="btn small" id="plugin-timeouts-open" title="高级设置：插件调用时长（超时会切割该插件）">${icon("bolt")}调用超时（高级）</button>`;
}

function timeoutInfo(data, id) {
  const own = Object.hasOwn(data.callTimeouts, id) ? data.callTimeouts[id] : undefined;
  const live = Object.hasOwn(data.activeCallTimeouts ?? {}, id) ? data.activeCallTimeouts[id] : undefined;
  const tip = `留空跟随当前全局值（${data.activeGlobalMs} 毫秒）` +
    (live === undefined ? "" : `，运行中的进程按 ${live} 毫秒`);
  const pending = live !== undefined && live !== (own ?? data.activeGlobalMs);
  return { own, live, tip, pending };
}

function willReload(data, plugin) {
  return data.activeCallTimeouts ? Object.hasOwn(data.activeCallTimeouts, plugin.id) : plugin.status === "active";
}

function dialogBody(data, plugins) {
  const { callTimeoutMs, bounds, defaultCallTimeoutMs } = data;
  const minutes = Math.round(defaultCallTimeoutMs / 60000);
  const rows = plugins.map((plugin) => {
    const { own, live, tip, pending } = timeoutInfo(data, plugin.id);
    const label = `${plugin.name || plugin.id} 的调用时长（毫秒）`;
    return `<div class="plugin-timeout-item">
      <div class="plugin-timeout-name"><strong>${e(plugin.name || plugin.id)}</strong><code>${e(plugin.id)}</code>
        <small class="plugin-timeout-live">${pending ? `运行中 ${e(live)} 毫秒，待重载` : ""}</small></div>
      <input type="number" min="${bounds.min}" max="${bounds.max}" step="1" data-plugin-timeout="${e(plugin.id)}"
        value="${own === undefined ? "" : e(own)}" placeholder="跟随全局" title="${e(tip)}" aria-label="${e(label)}">
      <button type="button" class="btn small" data-plugin-timeout-save="${e(plugin.id)}">${willReload(data, plugin) ? "保存并重载" : "仅保存"}</button>
    </div>`;
  }).join("");
  return `<div class="plugin-timeouts">
    <p class="hint">调用时长是宿主等待一次插件调用的上限，超时会切割该插件。允许 ${e(bounds.min)}–${e(bounds.max)} 毫秒，默认 ${e(defaultCallTimeoutMs)}（${e(minutes)} 分钟）。</p>
    <label class="form-field"><span>全局调用时长（毫秒）</span><input id="plugin-timeout-global" type="number"
      min="${e(bounds.min)}" max="${e(bounds.max)}" step="1" value="${e(callTimeoutMs)}"></label>
    <div class="plugin-timeout-row"><button type="button" class="btn small primary" id="plugin-timeout-global-save">保存</button>
      <small class="hint">当前全局值为 ${e(data.activeGlobalMs)} 毫秒，保存后需重启宿主才生效。</small>
      <button type="button" class="btn small" id="plugin-timeout-reset-size" title="清除记住的位置和大小，恢复默认窗口">重置窗口大小</button></div>
    <div class="plugin-timeout-filter">
      <h3>单个插件</h3>
      <input type="search" id="plugin-timeout-search" placeholder="搜索插件名或 id" aria-label="搜索插件（按名称或 id 过滤）" autocomplete="off">
    </div>
    <p class="hint">留空跟随当前全局值。运行中的插件保存后会重载，子插件和依赖它的插件可能短暂中断。未运行的插件下次启动时生效。</p>
    <div class="plugin-timeout-list">${rows || '<p class="hint">没有已安装的扩展插件。</p>'}</div>
    <p id="plugin-timeout-nomatch" class="hint" hidden>没有匹配的插件。</p>
    <p id="plugin-timeout-status" class="hint" role="status"></p>
  </div>`;
}

async function openDialog(app) {
  let data;
  try {
    data = await api("/api/plugin-runtime");
  } catch (error) {
    app.toast(error.message, true);
    return;
  }
  const plugins = extensionPlugins(app.state.status || { plugins: [] })
    .slice()
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  app.dialog("插件调用超时（高级设置）", dialogBody(data, plugins), null);
  const dlg = document.getElementById("dialog");
  if (dlg) {
    applyGeom(dlg);
    clampIntoView(dlg);
    setupFloating(dlg);
  }
  document.getElementById("plugin-timeout-reset-size")?.addEventListener("click", () => {
    try { localStorage.removeItem(GEOM_KEY); } catch { /* 记不住就只是不记位置 */ }
    if (dlg) dlg.style.cssText = "";
  });
  const note = document.getElementById("plugin-timeout-status");
  if (!note) return;
  let revision = data.revision;
  const say = (text, error = false) => {
    note.textContent = text;
    note.classList.toggle("error", error);
  };
  const panel = note.closest(".plugin-timeouts");
  const controls = [...panel.querySelectorAll("input,button")].filter(el => el.id !== "plugin-timeout-search");
  const search = panel.querySelector("#plugin-timeout-search");
  const items = [...panel.querySelectorAll(".plugin-timeout-item")];
  const noMatch = panel.querySelector("#plugin-timeout-nomatch");
  const applyFilter = () => {
    const q = search ? search.value.trim().toLowerCase() : "";
    let shown = 0;
    for (const item of items) {
      const name = item.querySelector(".plugin-timeout-name");
      const hit = !q || [name.querySelector("strong"), name.querySelector("code")]
        .some(el => el.textContent.toLowerCase().includes(q));
      item.hidden = !hit;
      if (hit) shown++;
    }
    if (noMatch) noMatch.hidden = !(items.length > 0 && shown === 0);
  };
  if (search) search.addEventListener("input", applyFilter);
  const save = async (input, plugin) => {
    if (app.dialogBusy) return;
    const value = plugin && !input.value && !input.validity.badInput ? null : input.valueAsNumber;
    if (value !== null && (!Number.isSafeInteger(value) || !input.validity.valid))
      return say(`请填写 ${data.bounds.min}–${data.bounds.max} 之间的整数毫秒。`, true);
    app.dialogBusy = true;
    controls.forEach(el => { el.disabled = true; });
    say("正在保存…");
    let persisted = false;
    try {
      // 单插件保存时由服务端在同一次请求里完成重载：重载跟着这次保存的先后顺序走，
      // 迟到的成功回执不会再对更新的进程触发一次重载。
      const patch = plugin ? { overrides: { [plugin.id]: value }, reload: willReload(data, plugin) } : { callTimeoutMs: value };
      const saved = await api("/api/plugin-runtime", { revision, ...patch });
      revision = saved.revision;
      persisted = true;
      input.defaultValue = input.value;
      if (!plugin) return say("全局调用时长已保存，重启宿主后生效。");
      const { id } = plugin;
      const result = saved.reloaded?.find(item => item.id === id);
      const outcome = result?.ok ? "已保存并重载" : result ? "已保存，重载失败" :
        patch.reload ? "已保存，未确认重载" : "已保存";
      try { await app.refreshStatus?.(); } catch { /* 以下以运行时接口为准 */ }
      const fresh = await api("/api/plugin-runtime");
      data = fresh;
      // 只更新未编辑的字段。草稿对应的磁盘值也变了时，保留旧版本检查，禁止覆盖别人的修改。
      let conflict = false;
      const sync = (field, next) => {
        const text = String(next ?? "");
        if (field.value === field.defaultValue && !field.validity.badInput) {
          field.value = field.defaultValue = text;
        } else if (text !== field.defaultValue) conflict = true;
      };
      sync(panel.querySelector("#plugin-timeout-global"), fresh.callTimeoutMs);
      for (const item of items) {
        const field = item.querySelector("input");
        const info = timeoutInfo(fresh, field.dataset.pluginTimeout);
        sync(field, info.own);
        field.title = info.tip;
        if (fresh.activeCallTimeouts)
          item.querySelector("button").textContent = info.live === undefined ? "仅保存" : "保存并重载";
        item.querySelector(".plugin-timeout-live").textContent = info.pending ? `运行中 ${info.live} 毫秒，待重载` : "";
      }
      if (!conflict) revision = fresh.revision;
      const { own, live, pending } = timeoutInfo(fresh, id);
      const changed = fresh.revision !== saved.revision ? "，之后设置又有更新" : "";
      const actual = live === undefined ? "未检测到运行值，下次启动时生效" :
        `当前生效 ${live} 毫秒${pending ? "，需重载" : ""}`;
      const warning = conflict ? "。其他草稿对应的设置也已变化，请保留草稿并重开窗口核对。" : "";
      say(`${id} ${outcome}${changed}。当前配置 ${own ?? fresh.activeGlobalMs} 毫秒，${actual}${warning}` +
        (result?.error ? "。本次重载错误：" + result.error : ""), conflict || pending || result?.ok === false);
    } catch (error) {
      if (plugin) {
        input.title = "请重新打开窗口确认当前运行值";
        input.closest(".plugin-timeout-item").querySelector(".plugin-timeout-live").textContent = "运行值待确认";
      }
      if (persisted) say("设置已保存，未能确认最新配置和运行值，请重开窗口核对。" + error.message, true);
      else if (error.status === 409) say("设置已变化，本次未保存。请关闭并重新打开调用超时窗口。", true);
      else say(error.message, true);
    } finally {
      app.dialogBusy = false;
      controls.forEach(el => { el.disabled = false; });
    }
  };
  panel.querySelector("#plugin-timeout-global-save").onclick = () => save(panel.querySelector("#plugin-timeout-global"));
  panel.querySelectorAll("[data-plugin-timeout-save]").forEach(button => {
    const plugin = plugins.find(p => p.id === button.dataset.pluginTimeoutSave);
    const input = button.closest(".plugin-timeout-item").querySelector("input");
    button.onclick = () => save(input, plugin);
  });
}

export function bindPluginTimeouts(app) {
  const open = app.content?.querySelector?.("#plugin-timeouts-open");
  if (open) open.onclick = async () => {
    if (open.disabled) return;
    open.disabled = true;
    try { await openDialog(app); } finally { open.disabled = false; }
  };
}

const GEOM_KEY = "wl.pluginTimeouts.geom";

function clampNum(v, lo, hi) {
  return Math.min(Math.max(v, lo), hi);
}

function loadGeom() {
  try {
    const raw = localStorage.getItem(GEOM_KEY);
    if (!raw) return null;
    const g = JSON.parse(raw);
    return g && typeof g === "object" ? g : null;
  } catch {
    return null;
  }
}

function saveGeom(patch) {
  try {
    localStorage.setItem(GEOM_KEY, JSON.stringify({ ...(loadGeom() || {}), ...patch }));
  } catch {
    /* 记不住就只是不记位置 */
  }
}

function applyGeom(dlg) {
  const g = loadGeom();
  if (!g) return;
  const vw = window.innerWidth, vh = window.innerHeight;
  // 记住的尺寸过小时放大到可用范围：列表至少能露出几行，按钮不至于被挤没。
  if (Number.isFinite(g.width)) dlg.style.width = `${clampNum(g.width, Math.min(420, vw - 16), vw - 16)}px`;
  if (Number.isFinite(g.height)) dlg.style.height = `${clampNum(g.height, Math.min(340, vh - 16), vh - 16)}px`;
  if (Number.isFinite(g.left) && Number.isFinite(g.top)) {
    dlg.style.margin = "0";
    dlg.style.left = `${g.left}px`;
    dlg.style.top = `${g.top}px`;
  }
}

function clampIntoView(dlg) {
  if (!dlg.style.left && !dlg.style.top) return;
  const r = dlg.getBoundingClientRect();
  const vw = window.innerWidth, vh = window.innerHeight;
  dlg.style.left = `${clampNum(parseFloat(dlg.style.left) || 0, 0, Math.max(0, vw - r.width))}px`;
  dlg.style.top = `${clampNum(parseFloat(dlg.style.top) || 0, 0, Math.max(0, vh - r.height))}px`;
}

function setupFloating(dlg) {
  const head = dlg.querySelector(".dialog-head");
  const grip = document.createElement("div");
  grip.className = "plugin-timeout-grip";
  grip.title = "拖动调整大小";
  grip.setAttribute("aria-hidden", "true");
  dlg.append(grip);

  const toFloatingAtRect = () => {
    const r = dlg.getBoundingClientRect();
    dlg.style.margin = "0";
    dlg.style.left = `${r.left}px`;
    dlg.style.top = `${r.top}px`;
    if (!dlg.style.width) dlg.style.width = `${r.width}px`;
    return r;
  };

  dlg.addEventListener("close", () => {
    dlg.style.cssText = "";
    grip.remove();
  }, { once: true });

  if (head) {
    head.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || ev.target.closest("button")) return;
      ev.preventDefault();
      const r = toFloatingAtRect();
      const dx = ev.clientX - r.left, dy = ev.clientY - r.top;
      head.setPointerCapture(ev.pointerId);
      const move = (e2) => {
        const rr = dlg.getBoundingClientRect();
        dlg.style.left = `${clampNum(e2.clientX - dx, 0, Math.max(0, window.innerWidth - rr.width))}px`;
        dlg.style.top = `${clampNum(e2.clientY - dy, 0, Math.max(0, window.innerHeight - rr.height))}px`;
      };
      const up = () => {
        head.removeEventListener("pointermove", move);
        head.removeEventListener("pointerup", up);
        head.removeEventListener("pointercancel", up);
        const rr = dlg.getBoundingClientRect();
        saveGeom({ left: Math.round(rr.left), top: Math.round(rr.top) });
      };
      head.addEventListener("pointermove", move);
      head.addEventListener("pointerup", up);
      head.addEventListener("pointercancel", up);
    });
  }

  grip.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    const r = toFloatingAtRect();
    dlg.style.height = `${r.height}px`;
    const sx = ev.clientX, sy = ev.clientY;
    grip.setPointerCapture(ev.pointerId);
    const move = (e2) => {
      const maxW = window.innerWidth - r.left - 8;
      const maxH = window.innerHeight - r.top - 8;
      dlg.style.width = `${clampNum(r.width + e2.clientX - sx, Math.min(420, maxW), maxW)}px`;
      dlg.style.height = `${clampNum(r.height + e2.clientY - sy, Math.min(320, maxH), maxH)}px`;
    };
    const up = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      grip.removeEventListener("pointercancel", up);
      const rr = dlg.getBoundingClientRect();
      saveGeom({ left: Math.round(rr.left), top: Math.round(rr.top), width: Math.round(rr.width), height: Math.round(rr.height) });
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
    grip.addEventListener("pointercancel", up);
  });
}
