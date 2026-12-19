/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { api, escapeHTML as e, viewedSession, sessionName } from "./api.js";
const number = (value) => Number(value).toLocaleString();
const currencies = Intl.supportedValuesOf?.("currency");
const diaryEnabled = (policy = {}) => policy.diary_enabled ?? policy.memory_mode === "diary";
export const DEFAULT_DIARY_LIMIT = 500_000;
const percentage = (value, limit) => limit > 0 && Number.isFinite(value) ? value.toFixed(2) + "%" : null;
const validCount = value => Number.isSafeInteger(value) && value >= 0;
const tokens = value => validCount(value) ? number(value) + " tokens" : "未报告";
const milliseconds = value => !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER
  ? "未报告" : value > 0 && value < 0.001 ? "<0.001 ms" : number(value) + " ms";

function inferenceMetrics(performance, compact) {
  if (!performance || typeof performance !== "object" || Array.isArray(performance)) return "";
  // API cache accounting and engine work need not use the same counters.
  const counts = [
    ["接口输入", tokens(performance.input_tokens)],
    ["接口缓存命中", tokens(performance.cached_tokens)],
    ["后端实际复用", tokens(performance.reused_tokens)],
    ["后端重新处理", tokens(performance.processed_tokens)],
  ];
  const times = [
    ["输入预处理", milliseconds(performance.prefill_ms)],
    ["首段正文", milliseconds(performance.first_text_ms)],
    ["请求总耗时", milliseconds(performance.total_ms)],
  ];
  if (compact) return "\n" + [...counts.slice(2), ...times].map(pair => pair.join(" ")).join(" · ");
  const group = rows => `<dl>${rows.map(([label, value]) =>
    `<div><dt>${label}</dt><dd>${e(value)}</dd></div>`).join("")}</dl>`;
  return `<details class="inference-metrics"><summary>最近一次请求的性能诊断</summary>
    ${group(times)}${group(counts)}
    <p>首段正文从发出请求计时，直到收到第一段非空回答。正文不含思考片段和工具调用。仅统计单次模型请求，不含同轮其他请求和页面渲染。</p>
    <p>输入预处理、实际复用和重新处理由后端报告。未报告的数值不会从缓存命中率推算。</p></details>`;
}

function requestMetrics(usage, performance) {
  let cache = usage?.cache;
  const cost = usage?.cost;
  // The final usage snapshot may omit counters sent in earlier SSE events.
  // Only fill an empty display from a matching API pair, never from engine work.
  const input = performance?.input_tokens, cached = performance?.cached_tokens;
  if (cache?.hit_tokens == null && cache?.miss_tokens == null && cache?.hit_percent == null &&
      validCount(input) && validCount(cached) && cached <= input &&
      (usage?.input_tokens == null || usage.input_tokens === input))
    cache = { hit_tokens: cached, miss_tokens: input - cached, hit_percent: input ? cached / input * 100 : null };
  const cachePercent = Number.isFinite(cache?.hit_percent) && cache.hit_percent >= 0 && cache.hit_percent <= 100
    ? cache.hit_percent.toLocaleString("zh-CN", { maximumFractionDigits: 2 }) + "%" : null;
  const cacheDetail = `最近一次请求缓存：命中 ${tokens(cache?.hit_tokens)}；未命中 ${tokens(cache?.miss_tokens)}；命中率 ${cachePercent || "未报告"}。`;
  const validMoney = value => Number.isFinite(value) && value >= 0;
  const reported = usage?.reported_cost;
  const reportedAmount = validMoney(reported?.amount) && typeof reported.currency === "string" &&
    (currencies ? currencies.includes(reported.currency) : /^[A-Z]{3}$/.test(reported.currency))
    ? `${reported.amount} ${reported.currency}` : null;
  const symbol = cost?.currency === "USD" ? "$" : "¥";
  const money = value => value > 0 && value < 0.000001 ? `<${symbol}0.000001` :
    symbol + value.toLocaleString("zh-CN", { maximumFractionDigits: 6 });
  const amount = (cost?.currency === "CNY" || cost?.currency === "USD") && cost.basis === "reference" ?
    validMoney(cost.amount) ? money(cost.amount) : validMoney(cost.min) && validMoney(cost.max) && cost.max >= cost.min ?
      `${money(cost.min)}–${money(cost.max)}` : null : null;
  const period = cost?.period === "off_peak" ? " · 低峰时段" : cost?.period ? " · 高峰或节假日" : "";
  const costDetail = reportedAmount ? `接口回传费用：${reportedAmount}。实际扣款以服务商账单为准。` : amount
    ? `参考费用：${amount}；参考价日期 ${cost.price_date}${period}。仅作参考，不等于账单。`
    : "参考费用：价格未知，暂不估算费用。";
  const scope = "以上缓存与费用仅对应最近一次模型请求，不含同轮其他工具调用或日记整理请求。";
  const costLabel = reportedAmount ? "本次回传 " + reportedAmount : amount ? "估算" + amount : "价格未知";
  return { compact: `缓存${cachePercent ? " " + cachePercent : "未报告"} · ${costLabel}`,
    cacheDetail, costDetail, scope };
}
export function renderContextMeter(value, compact = false) {
  const usage = value?.usage, estimate = value?.context_estimate,
    limit = value?.model?.context_window,
    percent = percentage(estimate ? estimate.percent : usage?.percent, limit),
    calibrated = estimate?.calibrated === true,
    source = calibrated ? "实测校准" : estimate ? "当前估算" : "最近实测";
  const projection = estimate && `${calibrated ? "预计输入" : "当前估算：输入"} ${number(estimate.input_tokens)} + 预留输出 ${number(estimate.reserved_output_tokens)}`;
  const basis = calibrated ? "以上次实测输入校准普通文本对话，新增消息和其他变化按估算计入。工具续轮、图片和临时资料不用于校准。" : "";
  const metrics = requestMetrics(usage, value?.performance);
  const performance = inferenceMetrics(value?.error ? null : value?.performance, compact);
  const measured = usage
    ? `最近请求实测：输入 ${number(usage.input_tokens)} + 输出 ${number(usage.output_tokens)} = ${number(usage.used_tokens)} tokens；${new Date(usage.measured_at).toLocaleString()}${usage.settings_changed ? "；设置已变更" : ""}`
    : performance ? "最近一次请求未提供完整的 token 用量。"
    : calibrated ? "最近请求的实测明细暂不可用。"
    : "尚无此模型和人格的实测记录；下一次对话后显示服务返回的 token 用量。";
  if (compact) {
    const label = !value
      ? "正在读取上下文…"
      : value.error
        ? value.error
        : `上下文 ${percent || (limit ? "未统计" : "容量未知")} · ${source} · ${metrics.compact}${usage?.settings_changed ? " · 设置已变更" : ""}`;
    const detail = estimate
      ? `${projection} tokens。${basis}${measured}`
      : `${measured}${usage && percent ? `；${number(usage.used_tokens)} / ${number(limit)} tokens · ${percent}` : ""}`;
    return `<div class="chat-context-compact"><span title="${e(`${detail} ${metrics.cacheDetail}${metrics.costDetail}${metrics.scope}${performance}`)}">${e(label)}</span>${value && !value.error && !limit ? '<a href="#models">填写模型容量</a>' : '<a href="#memory">会话与上下文设置</a>'}</div>`;
  }
  if (!value) return '<p class="muted">正在读取上下文统计…</p>';
  if (value.error) return `<p class="muted">${e(value.error)}</p>`;
  return `<div class="context-meter"><div class="row"><strong>${percent || (limit ? "暂无占用统计" : "上下文容量未知")} · ${source}</strong><div class="spacer"></div><span>${e(value.model?.name || "当前模型")} · ${limit ? number(limit) + " tokens" : "上限未提供"}</span></div>${percent ? `<progress max="100" value="${Math.max(0, Math.min(100, estimate ? estimate.percent : usage.percent))}" aria-label="上下文${source}占用">${percent}</progress>` : ""}${estimate ? `<p>${projection} = ${number(estimate.total_tokens)} tokens。${basis || "包含已保存上下文；新输入与工具结果会继续增加占用。"}</p>` : ""}<p>${e(measured)}${!limit ? ' <a href="#models">填写模型上下文上限</a>后才能计算占比和判断压缩时机。' : ""}</p><p>${e(metrics.cacheDetail)} ${e(metrics.costDetail)}</p><p>${e(metrics.scope)}</p>${performance}</div>`;
}
function renderDiarySettings(p, diary) {
  const first = diary?.budget_choice_required === true;
  const daily = first ? DEFAULT_DIARY_LIMIT : diary?.daily_memory_tokens ?? DEFAULT_DIARY_LIMIT;
  const mode = diary?.budget_unlimited ? "unlimited" : daily === DEFAULT_DIARY_LIMIT ? "default" : "limited";
  return `<div class="row context-options">
    <label><input id="context-diary-enabled" type="checkbox" name="diary_enabled" ${diaryEnabled(p) ? "checked" : ""}>自动整理为日记</label>
    <small>默认关闭。只控制后续生成。已有有效日记仍按历史范围用于上下文。</small>
  </div>
  <p class="muted">上下文保留有效日记与尚未覆盖的原文。没有日记时带入完整有效历史。已有日记按篇追加，不重新总结。原始档案始终保留，超出模型容量时会明确提示。</p>
  <div data-diary-settings ${diaryEnabled(p) ? "" : "hidden"}>
    ${first || Number.isFinite(diary?.daily_memory_tokens) ? `<div class="context-fields">
      <label>本会话的每日整理额度
        <select id="context-diary-budget" name="diary_budget_mode" aria-describedby="context-diary-budget-hint" required${diaryEnabled(p) ? "" : " disabled"}>
          <option value="default"${mode === "default" ? " selected" : ""}>默认 · 每天最多 50 万 token</option>
          <option value="limited"${mode === "limited" ? " selected" : ""}>自定义限额</option>
          <option value="unlimited"${mode === "unlimited" ? " selected" : ""}>不限额</option>
        </select>
      </label>
      <label data-diary-amount${mode === "limited" ? "" : " hidden"}>每日上限（token）
        <input id="context-diary-limit" name="diary_daily_limit" type="number" required min="${first ? 1 : 0}" max="10000000" step="1" value="${e(daily)}"${!diaryEnabled(p) || mode !== "limited" ? " disabled" : ""}>
        ${first ? "" : "<small>设为 0 可停止整理。</small>"}
      </label>
      <small id="context-diary-budget-hint">达到触发比例才会调用模型，按实际用量计费。1M 窗口从 80% 降至 50%，仅原文就可能超过 30 万 token。额度用完会跨天继续，不限额可能产生高额费用。</small>
    </div>` : ""}
    <div class="context-fields">
      <label>开始整理的占用比例（%）<input name="compression_trigger_percent" type="number" required min="10" max="95" step="1" value="${e(p.compression_trigger_percent ?? 80)}"></label>
      <label>整理后的目标占用比例（%）<input name="compression_target_percent" type="number" required min="5" max="94" step="1" value="${e(p.compression_target_percent ?? 50)}"></label>
    </div>
    <div class="row context-options">
      <button class="btn small" type="button" data-diary-defaults>恢复推荐值 80% / 50%</button>
      <small>目标比例须低于触发比例。达到触发比例后，系统会在后台优先写一篇日记。需要分批整理时，每写完一篇就检查一次占用，直至降到目标比例。额度不足时等待，额度恢复后自动继续。</small>
    </div>
    <div class="row context-options">
      <label><input type="checkbox" aria-describedby="context-diary-retry-hint" name="diary_retry_on_length" ${p.diary_retry_on_length === true ? "checked" : ""}>日记截断后缩小范围重试一次</label>
      <small id="context-diary-retry-hint">默认关闭。仅当服务明确报告输出截断且今日整理额度足够时才重试，会产生额外的 token 费用。</small>
    </div>
  </div>`;
}
function renderDiaryState(current) {
  const diary = current?.diary;
  if (!diary) return "";
  const unlimited = diary.budget_unlimited === true;
  const budget = [
    Number.isFinite(diary.budget_used) && `今日整理已用 ${number(diary.budget_used)} tokens（含预留）`,
    unlimited ? "每日整理不限额" : Number.isFinite(diary.daily_memory_tokens) && `每日限额 ${number(diary.daily_memory_tokens)} tokens`,
    !unlimited && Number.isFinite(diary.budget_remaining) && `今日整理剩余额度 ${number(diary.budget_remaining)} tokens`,
  ].filter(Boolean).join(" · ");
  const paused = diary.paused || diary.progress === "paused";
  let progress = diary.progress === "running" ? "正在后台整理日记。" : "";
  if (diary.progress === "waiting") {
    progress = "正在等待整理额度，额度恢复后自动继续。每日额度在北京时间早上 8 点重置。";
    if (!unlimited && diary.daily_memory_tokens === 0) progress = "每日限额为 0，已停止整理。调高额度后可继续。";
    else if (!unlimited && diary.budget_used === 0) progress = "每日限额不足以整理最早一段完整对话，请调高上方的每日整理额度并保存。";
  }
  return `<div class="context-diary-state">
    <p class="muted">日记 ${number(diary.count ?? diary.entries?.length ?? 0)} 篇 · 覆盖 ${number(diary.covered_messages ?? 0)} 条原文 · 剩余 ${number(diary.remaining_messages ?? current.available_messages ?? 0)} 条原文 · ${number(diary.chars ?? 0)} 字符${diary.enabled === false ? "；自动整理已关闭，已有有效日记仍按历史设置使用" : ""}。</p>
    ${budget ? `<p class="muted">${budget}。</p>` : ""}
    ${!paused && progress ? `<p role="status">${progress}</p>` : ""}
    ${diary.invalid ? '<p class="muted">部分日记的来源已变化，暂不带入上下文，需根据有效原文重建。</p>' : ""}
    ${diary.notice ? `<p class="muted">${e(diary.notice)}</p>` : ""}
    ${paused ? `<p class="form-error">日记整理已暂停，原文与已保存日记保留。${e(diary.paused?.reason || "")}</p><button class="btn small" type="button" data-diary-retry>恢复日记整理</button>` : ""}
  </div>`;
}
export function renderContextPanel(app) {
  const s = app.state, current = s.memoryContext, selected = viewedSession(s);
  const items = s.sessions?.length ? s.sessions : s.memoryCatalog?.sessions?.items || [];
  const choices = [
    { id: selected, name: current?.name || sessionName(s, selected) },
    ...items.filter((x) => x.id !== selected),
  ];
  const p = current?.policy;
  return `<section class="panel panel-body session-context-panel"><div class="row"><h2>所选档案的上下文</h2><div class="spacer"></div><a href="#bindings" class="btn small">切换使用的会话</a></div><div class="context-session-select"><label for="context-session">查看会话档案</label><select id="context-session">${choices.map((item) => `<option value="${e(item.id)}" ${item.id === selected ? "selected" : ""}>${e(item.name || item.id)}${item.id === s.session ? "（正在使用）" : ""}</option>`).join("")}</select><small>仅切换查看的档案，不改变当前使用的会话。</small></div>${renderContextMeter(current)}${p ? `<form id="context-form"><div class="context-session-select"><label for="context-history-scope">历史范围</label><select id="context-history-scope" name="history_scope"><option value="persona" ${p.history_scope === "persona" ? "selected" : ""}>仅当前人格版本</option><option value="session" ${p.history_scope !== "persona" ? "selected" : ""}>此会话全部历史（含旧人格）</option></select></div>${renderDiarySettings(p, current.diary)}<div class="row context-options"><label><input type="checkbox" name="history_enabled" ${(p.history_enabled ?? p.recent_lines !== 0) ? "checked" : ""}>带入历史消息</label><label><input type="checkbox" name="include_facts" ${p.include_facts ? "checked" : ""}>带入共享事实</label><div class="spacer"></div><button class="btn primary small" type="submit" ${s.chatBusy ? "disabled" : ""}>保存所选档案设置</button></div><p class="muted">当前范围内有 ${number(current.available_messages ?? 0)} 条有效历史消息（档案共 ${number(current.stored_messages ?? 0)} 条）。设置仅在点击保存后生效。</p>${renderDiaryState(current)}<p class="form-error" id="context-error" role="alert"></p></form>` : ""}</section>`;
}
function diaryBudget(data, saved) {
  const mode = data.get("diary_budget_mode");
  const first = saved?.budget_choice_required === true;
  if (mode === "unlimited") return saved?.budget_unlimited ? undefined : { unlimited_memory_tokens: true };
  if (!mode && !first) return;
  if (mode !== "limited" && mode !== "default") throw Error("请选择每日限额或不限额。");
  const raw = mode === "default" ? String(DEFAULT_DIARY_LIMIT) : data.get("diary_daily_limit");
  const limit = Number(raw);
  if (!raw?.trim() || !Number.isSafeInteger(limit) || limit < (first ? 1 : 0) || limit > 10000000)
    throw Error(`每日整理额度须为 ${first ? 1 : 0} 至 10,000,000 之间的整数。`);
  if (!first && !saved?.budget_unlimited && limit === saved?.daily_memory_tokens) return;
  return { daily_memory_tokens: limit, unlimited_memory_tokens: false };
}
export function bindContextSettings(app, reload) {
  const select = app.content.querySelector("#context-session");
  if (select)
    select.onchange = async () => {
      try {
        app.state.memorySession = select.value;
        app.state.memoryContext = null;
        await reload();
      } catch (error) {
        app.toast(error.message, true);
      }
    };
  const form = app.content.querySelector("#context-form");
  const loaded = app.state.memoryLoadedSession;
  const savedDiary = app.state.memoryContext?.diary;
  const diarySwitch = app.content.querySelector("#context-diary-enabled");
  const bindDefaults = () => {
    const reset = app.content.querySelector("[data-diary-defaults]");
    if (reset) reset.onclick = () => {
      form.querySelector('[name="compression_trigger_percent"]').value = "80";
      form.querySelector('[name="compression_target_percent"]').value = "50";
    };
  };
  if (diarySwitch && form) {
    const mode = form.querySelector("#context-diary-budget");
    const limit = form.querySelector("#context-diary-limit");
    const amount = form.querySelector("[data-diary-amount]");
    const syncBudget = () => {
      if (!mode || !limit) return;
      mode.disabled = !diarySwitch.checked;
      limit.disabled = mode.disabled || mode.value !== "limited";
      if (amount) amount.hidden = mode.value !== "limited";
    };
    if (mode) mode.onchange = syncBudget;
    diarySwitch.onchange = () => {
      form.querySelector("[data-diary-settings]").hidden = !diarySwitch.checked;
      syncBudget();
    };
    syncBudget();
  }
  bindDefaults();
  const retry = app.content.querySelector("[data-diary-retry]");
  if (retry) retry.onclick = async () => {
    retry.disabled = true;
    try {
      if (loaded !== viewedSession(app.state)) throw Error("正在查看的档案已改变，请重新读取后操作");
      await api("/api/memory/diary/retry", { id: loaded });
      await reload();
    } catch (error) {
      form.querySelector("#context-error").textContent = error.message;
      retry.disabled = false;
    }
  };
  if (form)
    form.onsubmit = async (event) => {
      event.preventDefault();
      const button = form.querySelector("button[type=submit]");
      button.disabled = true;
      const data = new FormData(form);
      try {
        if (loaded !== viewedSession(app.state)) throw Error("正在查看的档案已改变，请重新读取后操作");
        const context = {
          history_enabled: data.has("history_enabled"),
          include_facts: data.has("include_facts"),
          history_scope: data.get("history_scope"),
          diary_enabled: data.has("diary_enabled"),
          ...(data.has("diary_retry_on_length") ? { diary_retry_on_length: true } : {}),
          compression_trigger_percent: Number(data.get("compression_trigger_percent") ?? 80),
          compression_target_percent: Number(data.get("compression_target_percent") ?? 50),
        };
        if (!Number.isInteger(context.compression_trigger_percent) ||
             !Number.isInteger(context.compression_target_percent) ||
             context.compression_target_percent < 5 || context.compression_trigger_percent < 10 || context.compression_trigger_percent > 95 ||
             context.compression_target_percent >= context.compression_trigger_percent)
          throw Error("整理比例须为整数：触发比例为 10%–95%，目标至少为 5% 且低于触发比例。");
        const budget = context.diary_enabled ? diaryBudget(data, savedDiary) : undefined;
        const value = await api("/api/session/context", {
          id: loaded,
          context,
          ...(budget ? { diary_budget: savedDiary?.budget_choice_required ? { ...budget, initial_selection: true } : budget } : {}),
        });
        if (loaded === viewedSession(app.state)) app.state.memoryContext = value;
        if (loaded === app.state.session) app.state.sessionContext = value;
        await reload();
        app.toast("所选档案的上下文已保存，该会话下轮生效");
      } catch (error) {
        form.querySelector("#context-error").textContent = error.message;
        button.disabled = false;
      }
    };
}
