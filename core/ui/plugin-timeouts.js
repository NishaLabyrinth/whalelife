/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { api, escapeHTML as e, extensionPlugins } from "./api.js";
import { icon } from "./icons.js";

export function pluginTimeoutsButton() {
  return `<button type="button" class="btn small" id="plugin-timeouts-open" title="插件调用时长（超时会切割该插件）">${icon("bolt")}调用超时</button>`;
}

function dialogBody(data, plugins) {
  const { callTimeoutMs, callTimeouts, bounds, defaultCallTimeoutMs } = data;
  const minutes = Math.round(defaultCallTimeoutMs / 60000);
  const rows = plugins.map((plugin) => {
    const own = callTimeouts[plugin.id];
    const label = `${plugin.name || plugin.id} 的调用时长（毫秒）`;
    return `<div class="plugin-timeout-item">
      <div class="plugin-timeout-name"><strong>${e(plugin.name || plugin.id)}</strong><code>${e(plugin.id)}</code></div>
      <input type="number" min="${bounds.min}" max="${bounds.max}" step="1000" data-plugin-timeout="${e(plugin.id)}"
        value="${own === undefined ? "" : e(own)}" placeholder="跟随全局" title="留空 = 跟随全局（${e(callTimeoutMs)} 毫秒）" aria-label="${e(label)}">
      <button type="button" class="btn small" data-plugin-timeout-save="${e(plugin.id)}">保存并重载</button>
    </div>`;
  }).join("");
  return `<div class="plugin-timeouts">
    <p class="hint">调用时长是宿主等待一次插件调用的上限，超时会切割该插件。允许 ${e(bounds.min)}–${e(bounds.max)} 毫秒，默认 ${e(defaultCallTimeoutMs)}（${e(minutes)} 分钟）。</p>
    <label class="form-field"><span>全局调用时长（毫秒）</span><input id="plugin-timeout-global" type="number"
      min="${e(bounds.min)}" max="${e(bounds.max)}" step="1000" value="${e(callTimeoutMs)}"></label>
    <div class="plugin-timeout-row"><button type="button" class="btn small primary" id="plugin-timeout-global-save">保存</button>
      <small class="hint">保存后需重载宿主才生效；已运行的插件保持原有调用时长。</small></div>
    <h3>单个插件</h3>
    <p class="hint">留空 = 跟随全局。改完点「保存并重载」，只重载这个插件，马上生效。</p>
    <div class="plugin-timeout-list">${rows || '<p class="hint">没有已安装的扩展插件。</p>'}</div>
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
  app.dialog("插件调用超时", dialogBody(data, plugins), null);
  const note = document.getElementById("plugin-timeout-status");
  if (!note) return;
  let revision = data.revision;
  const say = (text, error = false) => {
    note.textContent = text;
    note.classList.toggle("error", error);
  };
  const globalInput = document.getElementById("plugin-timeout-global");
  const globalSave = document.getElementById("plugin-timeout-global-save");
  globalSave.onclick = async () => {
    const value = Number(globalInput.value);
    if (!Number.isSafeInteger(value)) return say("调用时长请填整数毫秒。", true);
    globalSave.disabled = true;
    try {
      const saved = await api("/api/plugin-runtime", { revision, callTimeoutMs: value });
      revision = saved.revision;
      globalInput.value = saved.callTimeoutMs;
      say("全局调用时长已保存；重载宿主后生效。");
    } catch (error) {
      say(error.message, true);
    } finally {
      globalSave.disabled = false;
    }
  };
  document.querySelectorAll("[data-plugin-timeout-save]").forEach((button) => {
    button.onclick = async () => {
      const id = button.dataset.pluginTimeoutSave;
      const input = [...document.querySelectorAll("[data-plugin-timeout]")]
        .find((el) => el.dataset.pluginTimeout === id);
      const raw = input ? input.value.trim() : "";
      const value = raw === "" ? null : Number(raw);
      if (value !== null && !Number.isSafeInteger(value)) return say("调用时长请填整数毫秒，或留空跟随全局。", true);
      button.disabled = true;
      try {
        const saved = await api("/api/plugin-runtime", { revision, overrides: { [id]: value } });
        revision = saved.revision;
        await api("/api/plugin", { id, action: "reload" });
        await app.refreshStatus();
        say(`已保存并重载 ${id}：${value === null ? "跟随全局" : value + " 毫秒"}。`);
      } catch (error) {
        say(error.message, true);
      } finally {
        button.disabled = false;
      }
    };
  });
}

export function bindPluginTimeouts(app) {
  const open = app.content?.querySelector?.("#plugin-timeouts-open");
  if (open) open.onclick = () => { void openDialog(app); };
}
