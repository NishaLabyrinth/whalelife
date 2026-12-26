/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// 下载源与出网代理可分别使用。只把公开的下载路径交给镜像。
// 整张卡片默认折叠，点标题栏即可展开，避免设置页出现多余的按钮行。
import { api, escapeHTML as e } from "./api.js";

const endpoint = "/api/network";
const testEndpoint = "/api/network/test";
const panelSelector = "[data-network-proxy]";
const sources = [
  ["multi", "自动 · 双镜像优先（推荐）", "依次尝试 GH-Proxy（gh-proxy.org）、GHFast（ghfast.top）和 GitHub。"],
  ["auto", "GitHub 优先", "GitHub 下载失败时使用 GH-Proxy（gh-proxy.org）。"],
  ["mirror", "GH-Proxy 优先", "GH-Proxy（gh-proxy.org）下载失败时直接使用 GitHub。"],
  ["github", "仅 GitHub", "只从 GitHub 下载，不使用公共加速或自定义镜像。"],
  ["custom", "自定义镜像优先", "自定义镜像下载失败时直接使用 GitHub。"],
];

function downloadHelp(mode) {
  const order = sources.find(([key]) => key === mode)?.[2] ?? "";
  return order + (mode === "github" ? "" : "镜像只接收公开下载路径。下载后仍会按 GitHub 的记录做摘要校验，模型请求和凭据不会发给镜像。");
}

function savedSettings(data) {
  return data?.settings ?? { enabled: false, url: "", no_proxy: "", direct_fallback: false };
}
function sameSettings(a, b) {
  return a.enabled === b.enabled && a.url === b.url && a.no_proxy === b.no_proxy &&
    (a.direct_fallback === true) === (b.direct_fallback === true);
}
function readDraft(panel) {
  return {
    enabled: panel.querySelector("#network-proxy-enabled")?.checked === true,
    url: panel.querySelector("#network-proxy-url")?.value?.trim() ?? "",
    no_proxy: panel.querySelector("#network-proxy-no-proxy")?.value?.trim() ?? "",
    direct_fallback: panel.querySelector("#network-direct-fallback")?.checked === true,
    download_mode: panel.querySelector("#network-download-mode").value,
    mirror_url: panel.querySelector("#network-mirror-url").value.trim(),
  };
}
function proxyHelp(enabled) {
  return enabled
    ? "代理用于插件商店、更新下载和未单独设置代理的模型请求。填写不含账号密码的 HTTP 地址，留空则使用环境变量 HTTPS_PROXY / HTTP_PROXY 和 NO_PROXY。"
    : "默认关闭。主干不读取环境变量中的代理，单独设置的模型代理仍生效。";
}
function routeText(result) {
  if (result.mode !== "proxy") return "直连";
  return "经代理" + (result.proxy ? " " + e(result.proxy) : "");
}

export function networkSettingsContent(app) {
  const ui = app.networkSettings;
  if (!ui || ui.expanded !== true) return "";
  if (ui.error && !ui.data) return `<div class="pref-row"><div class="pref-info">
    <div class="pref-description">${e(ui.error)} <button type="button" class="btn link small" data-proxy-retry>重试</button></div></div></div>`;
  if (!ui.data) return `<div class="pref-row"><div class="pref-info"><div class="pref-description">读取中…</div></div></div>`;
  const data = ui.data;
  const saved = savedSettings(data);
  // 未保存的编辑优先显示，避免保存失败或测试后把输入刷掉。
  const settings = ui.draft ?? saved;
  const unsaved = ui.draft ? !sameSettings(ui.draft, saved) : false;
  const mode = settings.download_mode ?? "multi";
  const busy = ui.saving || ui.testing;
  const result = ui.result
    ? (ui.result.ok
        ? `连接正常：${e(ui.result.url)} 返回 HTTP ${ui.result.status}，用时 ${ui.result.ms} ms（${routeText(ui.result)}）${unsaved ? "（按当前填写，尚未保存）" : ""}`
        : `连接失败：${e(ui.result.error || "未知错误")}，用时 ${ui.result.ms} ms（${routeText(ui.result)}）${unsaved ? "（按当前填写，尚未保存）" : ""}`)
    : "";
  return `<div class="pref-detail pref-editor">
    <label class="pref-title" for="network-download-mode">本体和插件下载源</label>
    <select id="network-download-mode" aria-describedby="network-download-help" ${busy ? "disabled" : ""}>
      ${sources.map(([key, label]) => `<option value="${key}"${mode === key ? " selected" : ""}>${label}</option>`).join("")}
    </select>
    <label class="pref-label" for="network-mirror-url" data-mirror-field ${mode === "custom" ? "" : "hidden"}>镜像地址</label>
    <input class="pref-input" id="network-mirror-url" type="url" spellcheck="false" autocomplete="off" maxlength="512"
      placeholder="https://mirror.example.com" aria-describedby="network-mirror-help" value="${e(settings.mirror_url)}"
      data-mirror-field ${mode === "custom" ? "" : "hidden"} ${busy ? "disabled" : ""}>
    <small class="pref-description" id="network-mirror-help" data-mirror-field ${mode === "custom" ? "" : "hidden"}>
      填写 HTTPS 基础地址可保留原路径。若服务要求拼接完整下载链接，请在地址末尾加上 /{url}。</small>
    <small class="pref-description" id="network-download-help">${e(downloadHelp(mode))}</small>
  </div>
  <div class="pref-row"><div class="pref-info">
      <label class="pref-title" for="network-proxy-enabled">使用出网代理</label>
      <small class="pref-description" id="network-proxy-help">${e(proxyHelp(settings.enabled))}</small></div>
    <div class="pref-action"><input class="pref-toggle" id="network-proxy-enabled" type="checkbox" role="switch" aria-label="出网代理" aria-describedby="network-proxy-help"
      ${settings.enabled ? "checked" : ""} ${busy ? "disabled" : ""}></div></div>
  <div class="pref-detail pref-editor">
    ${data.invalidProxy ? '<small class="pref-description">旧代理地址已隐藏，当前未启用。请改填不含凭据的 HTTP 地址，或清空地址后选择使用环境代理。</small>' : ""}
    <label class="pref-label" for="network-proxy-url">代理地址</label>
    <input class="pref-input" id="network-proxy-url" type="text" spellcheck="false" autocomplete="off"
      placeholder="http://127.0.0.1:7890（留空使用环境变量）" value="${e(settings.url)}" ${busy ? "disabled" : ""}>
    <label class="pref-label" for="network-proxy-no-proxy">不走代理的地址</label>
    <input class="pref-input" id="network-proxy-no-proxy" type="text" spellcheck="false" autocomplete="off"
      placeholder="127.0.0.1,localhost" value="${e(settings.no_proxy)}" ${busy ? "disabled" : ""}>
  </div>
  <div class="pref-row"><div class="pref-info">
      <label class="pref-title" for="network-direct-fallback">公开下载在代理连不上时回退直连</label>
      <small class="pref-description" id="network-direct-fallback-help">默认关闭。开启后，检查本体更新、读取商店目录和官方发行清单、下载公开文件时，如果代理连接失败，每个符合条件的请求可直连重试一次。模型列表、模型调用、带凭据的请求和其他普通请求仍按代理设置处理。原因不明的失败不会触发直连。</small></div>
    <div class="pref-action"><input class="pref-toggle" id="network-direct-fallback" type="checkbox" role="switch" aria-label="公开下载回退直连" aria-describedby="network-direct-fallback-help"
      ${settings.direct_fallback ? "checked" : ""} ${busy ? "disabled" : ""}></div></div>
  <div class="pref-detail">
    <div class="pref-inline-actions">
      <button type="button" class="btn small primary" data-proxy-save ${busy ? "disabled" : ""}>保存网络设置</button>
      <button type="button" class="btn small" data-proxy-test title="使用当前填写的代理设置连接 github.com，不保存设置" ${busy ? "disabled" : ""}>测试 GitHub 连接</button>
    </div>
    ${result ? `<div class="pref-description" data-proxy-result>${result}</div>` : ""}
    ${ui.error && ui.data ? `<div class="pref-description" data-proxy-error>${e(ui.error)}</div>` : ""}
  </div>`;
}

function sectionOf(panel) {
  return panel?.closest("section") ?? null;
}

function applyExpanded(app) {
  const panel = app.content.querySelector(panelSelector);
  const ui = app.networkSettings;
  if (!panel || !ui) return;
  const section = sectionOf(panel);
  const header = section?.querySelector(".panel-header");
  const body = panel.closest(".panel-body");
  const expanded = ui.expanded === true;
  if (header) header.setAttribute("aria-expanded", String(expanded));
  if (body) body.hidden = !expanded;
  if (section) section.classList.toggle("is-expanded", expanded);
}

async function load(app) {
  const ui = app.networkSettings;
  if (!ui || ui.reading || ui.saving) return;
  ui.reading = true;
  try {
    ui.data = await api(endpoint);
    delete ui.draft;
    ui.error = "";
  } catch (error) {
    if (error.status === 401) return app.requireLogin();
    ui.error = error.message;
  } finally {
    delete ui.reading;
  }
  paint(app);
}

function paint(app) {
  const panel = app.content.querySelector(panelSelector);
  if (!panel) return;
  panel.innerHTML = networkSettingsContent(app);
  bind(app);
  applyExpanded(app);
}

function bind(app) {
  const panel = app.content.querySelector(panelSelector);
  if (!panel) return;
  const ui = app.networkSettings;
  const mode = panel.querySelector("#network-download-mode");
  mode?.addEventListener("change", () => {
    for (const field of panel.querySelectorAll("[data-mirror-field]")) field.hidden = mode.value !== "custom";
    panel.querySelector("#network-download-help").textContent = downloadHelp(mode.value);
  });
  const toggle = panel.querySelector("#network-proxy-enabled");
  toggle?.addEventListener("change", () => {
    panel.querySelector("#network-proxy-help").textContent = proxyHelp(toggle.checked);
  });
  panel.querySelector("[data-proxy-retry]")?.addEventListener("click", () => load(app));
  panel.querySelector("[data-proxy-save]")?.addEventListener("click", async () => {
    if (ui.saving) return;
    const draft = readDraft(panel);
    ui.draft = draft;
    ui.saving = true;
    ui.result = undefined;
    paint(app);
    try {
      const saved = await api(endpoint, { revision: ui.data.revision, ...draft,
        mirror_url: draft.download_mode === "custom" ? draft.mirror_url : undefined });
      ui.data = saved;
      delete ui.draft;
      ui.error = "";
      app.toast("网络设置已保存");
    } catch (error) {
      ui.error = error.message;
    } finally {
      delete ui.saving;
      paint(app);
    }
  });
  panel.querySelector("[data-proxy-test]")?.addEventListener("click", async () => {
    if (ui.testing) return;
    // 测试当前填写的设置（可能尚未保存），并在结果里标明。
    const draft = readDraft(panel);
    ui.draft = draft;
    ui.testing = true;
    ui.result = undefined;
    paint(app);
    try {
      const { enabled, url, no_proxy } = draft;
      ui.result = await api(testEndpoint, { enabled, url, no_proxy });
    } catch (error) {
      ui.error = error.message;
    } finally {
      delete ui.testing;
      paint(app);
    }
  });
}

export function bindNetworkSettings(app) {
  app.networkSettings ??= {};
  const panel = app.content.querySelector(panelSelector);
  const header = sectionOf(panel)?.querySelector(".panel-header");
  if (header && header.dataset.proxyBound !== "1") {
    header.dataset.proxyBound = "1";
    const toggle = () => {
      if (app.networkSettings.expanded && panel.querySelector("#network-proxy-enabled"))
        app.networkSettings.draft = readDraft(panel);
      app.networkSettings.expanded = app.networkSettings.expanded !== true;
      paint(app);
    };
    header.addEventListener("click", toggle);
    header.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      toggle();
    });
  }
  return load(app);
}
