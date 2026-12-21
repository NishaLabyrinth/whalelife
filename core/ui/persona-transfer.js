/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { api, escapeHTML as e } from "./api.js";
import { icon } from "./icons.js";

// Remove the host document's nonce before any plugin page can be mounted.
const tab = (() => {
  const meta = globalThis.document?.querySelector?.('meta[name="wl-persona-tab"]');
  if (!meta?.content || !meta.remove) return;
  const value = meta.content;
  meta.remove();
  return /^[0-9a-f]{32}$/.test(value) ? value : undefined;
})();
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
  byte => byte.toString(16).padStart(2, "0")).join("");
const lockName = id => "whalelife.persona-edit." + id;
const watchers = new WeakMap();
const unsaved = "该人格有未保存的修改，请先在编辑它的窗口保存或放弃修改。";

// A shared Web Lock per edited persona is also visible when an editor tab is
// suspended. HTTP LAN pages fall back to asking other windows without sending text.
export function markPersonaEdit(app, id) {
  const watcher = watchers.get(app);
  if (!watcher || id === "new" || !navigator.locks || watcher.held.has(id)) return;
  const hold = new Promise(resolve => watcher.held.set(id, resolve));
  navigator.locks.request(lockName(id), { mode: "shared" }, () => hold)
    .catch(() => watcher.held.delete(id));
}

function watchEditors(app) {
  let watcher = watchers.get(app);
  if (!watcher) {
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("whalelife.persona-edits") : null;
    channel?.addEventListener("message", ({ data }) => {
      if (typeof data?.id === "string" && typeof data.check === "string" && app.state.personaDrafts[data.id]?.dirty)
        channel.postMessage({ blocked: data.check });
    });
    watcher = { channel, held: new Map() };
    watchers.set(app, watcher);
  }
  for (const [id, release] of watcher.held) if (!app.state.personaDrafts[id]?.dirty) {
    release();
    watcher.held.delete(id);
  }
  return watcher;
}

export async function checkPersonaEdits(app, id, revision) {
  const channel = watchers.get(app)?.channel;
  const draft = app.state.personaDrafts[id];
  if (draft?.dirty || app.state.personaSaving) throw Error(unsaved);
  if (revision !== app.state.config.revision || (draft && draft.configRevision !== revision))
    throw Error("配置已更改，请重新读取人格后再试。");
  if (navigator.locks) {
    const available = await navigator.locks.request(lockName(id), { ifAvailable: true }, lock => !!lock);
    if (!available) throw Error(unsaved);
  } else if (channel) {
    const check = randomId();
    let blocked = false;
    const receive = ({ data }) => { if (data?.blocked === check) blocked = true; };
    channel.addEventListener("message", receive);
    try {
      channel.postMessage({ check, id });
      await new Promise(resolve => setTimeout(resolve, 180));
    } finally { channel.removeEventListener("message", receive); }
    if (blocked) throw Error(unsaved);
  } else throw Error("当前浏览器无法核对其他窗口的编辑状态，请更换浏览器后再试。");
  if (app.state.personaDrafts[id]?.dirty) throw Error(unsaved);
  return draft?.revision;
}

async function encodeFile(file) {
  if (!file?.size || file.size > 4 * 1024 * 1024) throw Error("请选择不超过 4 MiB 的非空文件。");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let raw = "";
  for (let i = 0; i < bytes.length; i += 32768)
    raw += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(raw);
}

function download({ filename, data }) {
  const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

function historyMarkup(records, personas) {
  const items = records.map(row => {
    const name = personas.find(p => p.id === row.persona)?.name || row.persona;
    return `<li><strong>${row.action === "import" ? "导入" : "导出"}${name ? " · " + e(name) : ""}</strong> · ${e(row.result)}
      <div>${e(row.plugin)} · ${e(new Date(row.at).toLocaleString())}</div></li>`;
  });
  return `<details><summary>最近的授权记录</summary>${items.length
    ? `<ul>${items.join("")}</ul>` : "暂无记录"}</details>`;
}

function pluginLabel(plugin) {
  return `<strong><bdi>${e(plugin.name)}</bdi></strong> <code>${e(plugin.id)}</code>`;
}

function openTransfer(app, tab) {
  const { personas, revision: configRevision } = app.state.config;
  const dialog = document.createElement("dialog");
  dialog.className = "persona-transfer";
  dialog.setAttribute("aria-labelledby", "transfer-title");
  dialog.innerHTML = `<div class="dialog-head"><h2 id="transfer-title" tabindex="-1">人格导入与导出</h2>
    <button type="button" data-dismiss class="icon-btn" aria-label="关闭对话框">${icon("close")}</button></div>
    <div class="dialog-body"><div data-step>正在读取可用插件…</div>
      <p class="form-error" role="alert"></p></div>
    <div class="dialog-foot"><button type="button" data-back class="btn link">重新选择</button>
      <button type="button" data-dismiss class="btn">取消</button><button type="button" data-next class="btn primary"></button></div>`;
  const get = selector => dialog.querySelector(selector);
  const title = get("h2"), body = get("[data-step]"), error = get(".form-error");
  const back = get("[data-back]"), next = get("[data-next]");
  let ticket, timeout, deadline, nextTask, busy = false, confirming = false;
  const call = (action, params) => api("/api/persona/transfer", { action, tab, ...params });
  function cancelTicket(id = ticket) {
    if (id) void call("cancel", { ticket: id }).catch(() => {});
    ticket = undefined;
    clearTimeout(timeout);
  }
  function dismiss() {
    if (confirming) return;
    cancelTicket();
    nextTask = undefined;
    window.removeEventListener("hashchange", dismiss);
    window.removeEventListener("pagehide", dismiss);
    dialog.close();
    dialog.replaceChildren();
    dialog.remove();
  }
  function failed(message) {
    cancelTicket();
    nextTask = undefined;
    body.replaceChildren();
    error.textContent = message;
    next.hidden = true;
    back.hidden = false;
    back.focus();
  }
  function accept(response) {
    if (!dialog.open) {
      cancelTicket(response.ticket);
      return false;
    }
    ticket = response.ticket;
    clearTimeout(timeout);
    // Previewing an edited draft rotates the ticket but does not extend it.
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      failed("本次操作已过期，请重新选择。");
      return false;
    }
    timeout = setTimeout(() => failed("本次操作已过期，请重新选择。"), remaining);
    return true;
  }

  async function run(task) {
    if (busy || !dialog.open) return;
    busy = true;
    error.textContent = "";
    const controls = [...dialog.querySelectorAll("[data-step] input, [data-step] select, [data-step] textarea, [data-next], [data-back]")];
    controls.forEach(el => { el.disabled = true; });
    try { await task(); }
    catch (err) {
      if (dialog.open) {
        if (ticket || confirming) failed(err.message);
        else error.textContent = err.message;
      }
    } finally {
      confirming = busy = false;
      controls.forEach(el => { el.disabled = false; });
    }
  }
  function show(heading, html, label, task, initial = false) {
    title.textContent = heading;
    body.innerHTML = html;
    next.textContent = label;
    next.hidden = !label;
    back.hidden = initial;
    nextTask = task;
    title.focus();
    get(".dialog-body").scrollTop = 0;
  }

  async function createDone(result) {
    try {
      const latest = await api("/api/model-config");
      app.state.config = latest;
      // A successful create changes only the new persona. Never rebase drafts
      // across any other edit, including a save from another tab.
      if (result.configRevision && latest.revision === result.configRevision) {
        for (const draft of Object.values(app.state.personaDrafts))
          if (draft.configRevision === configRevision) draft.configRevision = latest.revision;
      }
      if (app.state.page === "personas") app.render();
      app.toast("已创建新人格，当前聊天人格保持不变。");
    } catch {
      app.toast("已创建新人格。列表刷新失败，请重新读取，不要重复导入。", true);
    }
  }

  function review(plugin, preview, selection) {
    if (!accept(preview)) return;
    const exporting = !!selection, direction = exporting ? "export" : "import";
    const fields = selection?.fields || ["name", "prompt"];
    const name = fields.includes("name") ? "人格名称" : "来源人格（名称不导出）";
    show(exporting ? "确认导出" : "确认创建新人格",
      `<p>${exporting ? "接收插件" : "来源插件"}　${pluginLabel(plugin)}</p>
       <div class="transfer-content"><span>${name}</span><strong><bdi>${e(preview.name)}</bdi></strong></div>
       ${fields.includes("prompt") ? `<div class="transfer-content"><span>完整人格提示词</span><pre dir="auto" tabindex="0"></pre></div>` : ""}
       <p class="transfer-note">${exporting
         ? "插件仅获得本次选中的资料，可能保存副本。交付后无法收回。"
         : "只创建一个新人格，使用默认权限。不会覆盖或切换人格，也不会导入模型、记忆和聊天记录。"}</p>`,
      exporting ? "仅允许本次" : "确认创建", async () => {
        if (selection) await checkPersonaEdits(app, selection.id, configRevision);
        if (!ticket || !dialog.open) return;
        if (performance.now() >= deadline) throw Error("本次操作已过期，请重新选择。");
        clearTimeout(timeout);
        confirming = true;
        const result = await call("confirm", { ticket, plugin: plugin.id, instance: plugin.instance, direction });
        ticket = undefined;
        confirming = false;
        dismiss();
        if (exporting) {
          try { download(result); }
          catch { app.toast("已交付资料，但未能下载文件。请检查浏览器设置。", true); }
        } else await createDone(result);
      });
    // HTML parsing would strip the first newline and normalize carriage returns.
    if (fields.includes("prompt")) get("pre").textContent = preview.prompt;
  }

  function edit(plugin, draft) {
    if (!accept(draft)) return;
    show("预览并编辑", `<p>来源插件　${pluginLabel(plugin)}</p>
      <label class="form-field"><span>人格名称</span><input name="name" maxlength="100" required></label>
      <label class="form-field"><span>完整人格提示词</span><textarea name="prompt" rows="8" spellcheck="false" required></textarea></label>
      <p class="hint">请检查文件里的指令。修改不会发回插件，请在开始解析后的两分钟内完成确认。</p>`, "核对内容", async () => {
      const name = get("[name=name]").value.trim(), prompt = get("[name=prompt]").value;
      if (!name || !prompt.trim() || new TextEncoder().encode(prompt).length > 32768) {
        error.textContent = "请填写名称和提示词。提示词不能超过 32 KiB。";
        return;
      }
      if (personas.some(p => p.name.trim() === name)) {
        error.textContent = "已有人格使用这个名称，请换一个。";
        return;
      }
      clearTimeout(timeout);
      const preview = await call("previewImport", { ticket, plugin: plugin.id, instance: plugin.instance, name, prompt });
      review(plugin, preview);
    });
    get("[name=name]").value = draft.name;
    get("[name=prompt]").value = draft.prompt;
  }

  async function choose() {
    cancelTicket();
    title.textContent = "人格导入与导出";
    body.textContent = "正在读取可用插件…";
    next.hidden = true;
    const { plugins, records } = await call("list");
    if (!dialog.open) return;
    const directions = [["import", "导入", "canImport"], ["export", "导出", "canExport"]]
      .filter(([, , key]) => plugins.some(p => p[key]));
    const recordsHtml = historyMarkup(records, personas);
    if (!directions.length) {
      show("人格导入与导出", `<p>暂无可用插件。请先安装并启用支持人格导入或导出的插件。</p>${recordsHtml}`, "", null, true);
      return;
    }
    const initial = direction => {
      const exporting = direction === "export";
      const candidates = plugins.filter(p => exporting ? p.canExport : p.canImport);
      const options = candidates.map(p => `<option value="${e(p.id)}">${e(p.name)} · ${e(p.id)}</option>`).join("");
      const selection = app.state.personaSelection;
      const personaOptions = personas.map(p => `<option value="${e(p.id)}"${p.id === selection ? " selected" : ""}>${e(p.name)} · ${e(p.id)}</option>`).join("");
      show("人格导入与导出", `<div class="transfer-direction">${directions.map(([value, label]) =>
        `<button type="button" class="btn" data-direction="${value}" aria-pressed="${direction === value}">${label}</button>`).join("")}</div>
        <label class="form-field"><span>${exporting ? "接收插件" : "解析插件"}</span><select name="plugin">${options}</select>
          <small data-plugin-id>${e(candidates[0].id)}</small></label>
        ${exporting
          ? `<label class="form-field"><span>已保存的人格</span><select name="persona">${personaOptions}</select></label>
             <fieldset><legend>本次导出的内容</legend>
               <label class="checkbox-label"><input type="checkbox" name="name" checked>人格名称</label>
               <label class="checkbox-label"><input type="checkbox" name="prompt">完整人格提示词</label></fieldset>`
          : `<label class="form-field"><span>人格文件</span><input type="file" name="file">
             <small>文件不超过 4 MiB。点击「解析文件」后，所选插件会收到整个文件。请仅使用你信任的插件。</small></label>`}
        ${recordsHtml}`, exporting ? "预览导出" : "解析文件", async () => {
          const plugin = candidates.find(p => p.id === get("[name=plugin]").value);
          if (!plugin) throw Error("请重新选择插件。");
          const target = { plugin: plugin.id, instance: plugin.instance, configRevision };
          if (exporting) {
            const id = get("[name=persona]").value;
            if (!id) throw Error("请先保存一个人格。");
            const fields = ["name", "prompt"].filter(field => get(`[name=${field}]`).checked);
            if (!fields.length) throw Error("请至少选择一项导出内容。");
            const revision = await checkPersonaEdits(app, id, configRevision);
            deadline = performance.now() + 120000;
            if (dialog.open) review(plugin, await call("previewExport", { ...target, id, fields, revision }), { id, fields });
          } else {
            const file = get("[name=file]").files[0];
            const data = await encodeFile(file);
            deadline = performance.now() + 120000;
            if (dialog.open) edit(plugin, await call("parse", { ...target, filename: file.name, data }));
          }
        }, true);
      get("[name=plugin]").onchange = event => { get("[data-plugin-id]").textContent = event.target.value; };
      body.querySelectorAll("[data-direction]").forEach(button => {
        button.addEventListener("click", event => {
          if (event.isTrusted && !busy && button.dataset.direction !== direction) {
            error.textContent = "";
            initial(button.dataset.direction);
          }
        });
      });
    };
    initial(directions[0][0]);
  }

  next.hidden = back.hidden = true;
  back.addEventListener("click", event => { if (event.isTrusted && !back.hidden) return run(choose); });
  next.addEventListener("click", event => {
    if (event.isTrusted && event.detail < 2 && !next.hidden && nextTask) return run(nextTask);
  });
  dialog.querySelectorAll("[data-dismiss]").forEach(el => { el.onclick = dismiss; });
  dialog.oncancel = event => { event.preventDefault(); dismiss(); };
  window.addEventListener("hashchange", dismiss);
  window.addEventListener("pagehide", dismiss);
  document.body.append(dialog);
  dialog.showModal();
  void run(choose);
}

export function bindPersonaTransfer(app) {
  const trigger = app.content.querySelector("[data-persona-transfer]");
  if (!trigger) return;
  watchEditors(app);
  trigger.addEventListener("click", event => {
    if (!event.isTrusted || window !== window.top || document.querySelector("dialog.persona-transfer")) return;
    if (!tab) return app.toast("请刷新主干控制台后再试。", true);
    return openTransfer(app, tab);
  });
}
