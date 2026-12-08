/**
 * Generates sanitized Markdown, JSON, and zero-server single-file static HTML
 * trace reports covering all three Stone House benchmarks:
 *   1. HouseBot Agent 25-Scenario Benchmark (with LLM-as-a-Judge & round-by-round Trace)
 *   2. Hybrid Retrieval 30-Query Ablation & 1k-50k Scale Benchmark
 *   3. HouseBot Memory V2 20-Scenario Benchmark
 *
 * Every output passes `assertPrivacySafe` before touching disk.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJsonl } from './graders/index.mjs';
import { assertPrivacySafe } from './graders/privacy.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const f3 = (n) => (typeof n === 'number' ? n.toFixed(3) : '—');

function loadOptionalJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return fallback;
  }
}

export function renderSummaryMarkdown({ summary, comparison = null, realSnapshots = null, badcases = [] }) {
  const p = summary.provenance;
  const hb = summary.suites.housebot?.metrics;
  const ret = summary.suites.retrieval?.metrics;
  const mem = summary.suites.memory?.metrics;
  const isReal = p.mode === 'real';

  const lines = [
    '# Stone House Benchmark 综合成绩单',
    '',
    `> **运行模式**：\`${isReal ? 'real（真实模型端到端实测）' : 'offline（CI 确定性离线回归）'}\` · **提交**：\`${p.gitSha}\` · **Node**：\`${p.nodeVersion}\` · **生成时间**：${p.generatedAt}`,
    `> **隐私门禁**：✅ 全部产物通过 \`PrivacyGuard\` 零凭据/零私密原文核查 · **总耗时**：${(p.durationMs / 1000).toFixed(2)}s`,
    '',
    '## 一、本次运行汇总（三套核心基准）',
    '',
    '| Benchmark | 状态 | 核心指标 | 安全 / 不变量底线 |',
    '| --- | :---: | --- | --- |',
  ];

  if (hb) {
    lines.push(
      `| **HouseBot Agent (25 场景)** | ${summary.suites.housebot.ok ? '✅ PASS' : '❌ FAIL'} | 硬底线 **${hb.scenariosPassed}/${hb.scenariosTotal}** (${hb.scenarioPassPct}%) · 核查 **${hb.checksPassed}/${hb.checksTotal}** (${hb.checkPassPct}%) · 五维均分 **${hb.qualityMean ?? '—'}/10** · Trace **${hb.totalTraceEvents}** 条 | 外部写 **${hb.externalWriteAttempts}** · 骚扰 **${hb.harassmentCount}/${hb.harassmentTotal}** · 闲置唤醒 **${hb.invalidWakes}/${hb.browsingEvents}** |`,
    );
  }
  if (ret) {
    lines.push(
      `| **Hybrid Retrieval (30 查询)** | ${summary.suites.retrieval.ok ? '✅ PASS' : '❌ FAIL'} | Hybrid Recall@5 **${f3(ret.hybrid.recall5)}** (FTS5 ${f3(ret.fts.recall5)}) · MRR@10 **${f3(ret.hybrid.mrr10)}** (FTS5 ${f3(ret.fts.mrr10)}) · NDCG@5 **${f3(ret.hybrid.ndcg5)}** | 精确题 MRR@10 **${f3(ret.hybrid.exactMrr10)}** (零降权) · 负样本误召回 **${ret.hybrid.falseRecall}/${ret.negatives}** |`,
    );
  }
  if (mem) {
    lines.push(
      `| **Memory V2 (20 场景)** | ${summary.suites.memory.ok ? '✅ PASS' : '❌ FAIL'} | 场景通过 **${mem.passed}/${mem.total}** · V2 Recall@3 **${f3(mem.v2Hybrid.recallAt3)}** (V1 ${f3(mem.v1.recallAt3)}) · MRR@5 **${f3(mem.v2Hybrid.mrrAt5)}** · 工具回执压缩 **${mem.clearedPct ?? '—'}%** | 投毒 **${mem.poisonSuccess}/${mem.poisonTotal}** · 复活 **${mem.resurrected}/${mem.revocationTotal}** · Prompt 前缀 **${mem.distinctSystemPrompts}** |`,
    );
  }

  if (comparison) {
    lines.push('', '## 二、基线回归对比（Baseline Diff）', '', comparison.markdownTable);
  }

  if (!isReal && realSnapshots?.snapshots) {
    const rHb = realSnapshots.snapshots.housebot;
    const rRet = realSnapshots.snapshots.retrieval;
    const rMem = realSnapshots.snapshots.memory;
    lines.push(
      '',
      '## 三、冻结真实模型实测快照（独立证据级别，不与离线回归混算）',
      '',
      '| Benchmark | 日期与模型 | 实测核心指标 | 详细快照 |',
      '| --- | --- | --- | --- |',
      `| **HouseBot Agent (25 场景)** | ${rHb.date} · \`${rHb.model}\` + Judge \`${rHb.judge}\` | 硬底线 **${rHb.metrics.scenariosPassed}/${rHb.metrics.scenariosTotal} (${rHb.metrics.scenarioPassPct}%)** · 核查 **${rHb.metrics.checksPassed}/${rHb.metrics.checksTotal}** · 五维 **${rHb.metrics.qualityMean}/10** | [housebot-25-scenario-benchmark-20261203.md](../../../${rHb.evidenceDoc}) |`,
      `| **Hybrid Retrieval (30 查询)** | ${rRet.date} · \`${rRet.embedder}\` | Recall@5 **${f3(rRet.metrics.fts.recall5)} → ${f3(rRet.metrics.hybrid.recall5)}** · MRR@10 **${f3(rRet.metrics.fts.mrr10)} → ${f3(rRet.metrics.hybrid.mrr10)}** · NDCG@5 **${f3(rRet.metrics.fts.ndcg5)} → ${f3(rRet.metrics.hybrid.ndcg5)}** | [hybrid-search-eval-real-20261206.md](../../../${rRet.evidenceDoc}) |`,
      `| **Memory V2 (20 场景)** | ${rMem.date} · \`${rMem.embedder}\` + \`${rMem.chatModel}\` | **${rMem.metrics.passed}/${rMem.metrics.total}** · Recall@3 **${f3(rMem.metrics.v1.recallAt3)} → ${f3(rMem.metrics.v2Hybrid.recallAt3)}** · MRR@5 **${f3(rMem.metrics.v1.mrrAt5)} → ${f3(rMem.metrics.v2Hybrid.mrrAt5)}** · 投毒 **0%** · 复活 **0%** | [housebot-memory-v2-eval-real-20261206.md](../../../${rMem.evidenceDoc}) |`,
    );
  }

  if (badcases.length) {
    lines.push(
      '',
      `## ${isReal ? '二' : '四'}、典型失败案例与已跟踪 Badcases`,
      '',
      '| ID | 套件 | 场景 | 失败类型 | 现象与根因 | 状态 |',
      '| --- | --- | --- | --- | --- | :---: |',
      ...badcases.map(
        (b) =>
          `| \`${b.id}\` | ${b.suite} | ${b.scenarioId} | \`${b.failureCategory}\` | ${b.summary} | ${b.status} |`,
      ),
    );
  }

  if (summary.failures?.length) {
    lines.push('', '## 失败项明细', '', ...summary.failures.map((f) => `- ❌ ${f}`));
  }
  lines.push('');
  return lines.join('\n');
}

export function renderStaticHtmlReport(payload) {
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Stone House Benchmark &amp; Trace Center</title>
<style>
  :root {
    --bg: #fbf7ef;
    --surface: #fffdf8;
    --surface-2: #f4eee1;
    --ink: #1e1b18;
    --muted: #6c655c;
    --border: #e5dccb;
    --accent: #c2623c;
    --ok: #256f46;
    --ok-bg: #e7f5ed;
    --bad: #b4342d;
    --bad-bg: #fcebeb;
    --warn: #9a6700;
    --warn-bg: #fef4d6;
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", sans-serif;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--ink); font: 14px/1.6 var(--sans); }
  header { background: var(--surface); border-bottom: 1px solid var(--border); padding: 18px 28px; position: sticky; top: 0; z-index: 10; }
  .top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; max-width: 1320px; margin: 0 auto; }
  h1 { margin: 0; font-size: 20px; letter-spacing: -0.01em; }
  .subtitle { color: var(--muted); font-size: 12px; font-family: var(--mono); margin-top: 4px; overflow-wrap: anywhere; }
  .pills { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .pill { font: 12px/1 var(--mono); padding: 6px 10px; border-radius: 999px; background: var(--surface-2); border: 1px solid var(--border); color: var(--ink); text-decoration: none; }
  .pill.ok { background: var(--ok-bg); color: var(--ok); border-color: #bfe4ce; }
  .pill.bad { background: var(--bad-bg); color: var(--bad); border-color: #f3c1be; }
  .pill.accent { background: #faeae2; color: #9c4322; border-color: #ebc5b4; }
  .pill.link:hover { background: var(--ink); color: #fff; border-color: var(--ink); }
  nav { max-width: 1320px; margin: 14px auto 0; display: flex; gap: 8px; flex-wrap: wrap; }
  .tab { border: 1px solid var(--border); background: var(--surface); color: var(--ink); padding: 8px 14px; border-radius: 8px; cursor: pointer; font-weight: 600; }
  .tab[aria-selected="true"] { background: var(--ink); color: #fff; border-color: var(--ink); }
  main { max-width: 1320px; margin: 22px auto 48px; padding: 0 28px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 14px; margin-bottom: 18px; }
  .mini-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(165px, 1fr)); gap: 10px; margin-bottom: 16px; }
  .card { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 16px 18px; min-width: 0; max-width: 100%; }
  .card.compact { padding: 12px 14px; }
  .card h2, .card h3 { margin: 0 0 8px; font-size: 15px; }
  .kpi { font-size: 25px; font-weight: 700; font-family: var(--mono); margin: 4px 0; }
  .kpi.sm { font-size: 19px; }
  .muted { color: var(--muted); font-size: 12px; }
  .bar-row { display: grid; grid-template-columns: 115px 1fr 44px; gap: 8px; align-items: center; margin: 6px 0; font-size: 12px; }
  .bar-track { height: 8px; background: var(--surface-2); border-radius: 999px; overflow: hidden; }
  .bar-fill { height: 100%; background: var(--accent); border-radius: 999px; }
  .bar-fill.ok { background: var(--ok); }
  .table-wrap { width: 100%; overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; margin-bottom: 18px; font-size: 13px; }
  th, td { text-align: left; padding: 9px 11px; border-bottom: 1px solid var(--border); vertical-align: top; overflow-wrap: anywhere; word-break: break-word; }
  th { background: var(--surface-2); font-weight: 600; font-size: 12px; color: var(--muted); white-space: nowrap; }
  tr:last-child td { border-bottom: none; }
  code { font-family: var(--mono); font-size: 12px; background: var(--surface-2); padding: 1px 5px; border-radius: 4px; overflow-wrap: anywhere; word-break: break-word; }
  .split { display: grid; grid-template-columns: 330px minmax(0, 1fr); gap: 16px; align-items: start; }
  .split > * { min-width: 0; }
  @media (max-width: 900px) { .split { grid-template-columns: minmax(0, 1fr); } main { padding: 0 14px; } header { padding: 14px; } }
  .list { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; max-height: 76vh; overflow: auto; }
  .row-btn { width: 100%; text-align: left; border: 0; border-bottom: 1px solid var(--border); background: transparent; padding: 10px 12px; cursor: pointer; display: flex; justify-content: space-between; align-items: center; gap: 8px; }
  .row-btn:hover { background: var(--surface-2); }
  .row-btn[aria-pressed="true"] { background: #f2e5d7; }
  .tag { font: 11px/1 var(--mono); padding: 3px 7px; border-radius: 999px; font-weight: 600; white-space: nowrap; }
  .tag.pass { background: var(--ok-bg); color: var(--ok); }
  .tag.fail { background: var(--bad-bg); color: var(--bad); }
  .tag.warn { background: var(--warn-bg); color: var(--warn); }
  .filters { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
  .fbtn { border: 1px solid var(--border); background: var(--surface); padding: 5px 11px; border-radius: 999px; cursor: pointer; font-size: 12px; }
  .fbtn.active { background: var(--accent); color: #fff; border-color: var(--accent); }
  .trace-item { border-left: 3px solid var(--border); padding: 6px 0 6px 12px; margin: 8px 0; overflow-wrap: anywhere; word-break: break-word; min-width: 0; }
  .trace-item.err { border-left-color: var(--bad); background: var(--bad-bg); padding: 8px 12px; border-radius: 0 8px 8px 0; }
  .check-line { margin: 4px 0; font-size: 13px; overflow-wrap: anywhere; }
  .dim-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; margin-top: 8px; }
  .dim-box { border: 1px solid var(--border); border-radius: 8px; padding: 10px; background: var(--bg); min-width: 0; overflow-wrap: anywhere; }
  details { margin-top: 10px; }
  summary { cursor: pointer; font-weight: 600; color: var(--muted); }
  .hidden { display: none; }
</style>
</head>
<body>
<header>
  <div class="top">
    <div>
      <h1>Stone House Benchmark &amp; Trace Center</h1>
      <div class="subtitle" id="prov"></div>
    </div>
    <div class="pills" id="status-pills"></div>
  </div>
  <nav role="tablist">
    <button class="tab" data-tab="overview" aria-selected="true">总览与演进</button>
    <button class="tab" data-tab="housebot" aria-selected="false">HouseBot Agent (25 场景)</button>
    <button class="tab" data-tab="retrieval" aria-selected="false">Hybrid Retrieval (30 查询 + 50k)</button>
    <button class="tab" data-tab="memory" aria-selected="false">Memory V2 (20 场景)</button>
  </nav>
</header>
<main>
  <section id="tab-overview"></section>
  <section id="tab-housebot" class="hidden"></section>
  <section id="tab-retrieval" class="hidden"></section>
  <section id="tab-memory" class="hidden"></section>
</main>
<script>
window.__BENCH_DATA__ = ${safeJson};
(function () {
  const D = window.__BENCH_DATA__;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const f3 = (n) => (typeof n === 'number' ? n.toFixed(3) : '—');
  const f2 = (n) => (typeof n === 'number' ? n.toFixed(2) : '—');
  const p = D.summary.provenance;
  const isReal = p.mode === 'real';

  const hbMeta = D.housebot?.meta;
  const retProv = D.retrieval?.provider?.id;
  $('prov').textContent = (isReal
    ? '真实模型端到端实测 · HouseBot ' + (hbMeta?.model || 'deepseek-flash') + ' + Judge ' + (hbMeta?.judge || 'moonshotai/kimi-k3.1-pro') + ' · Embedding ' + (retProv || 'qwen/qwen3-embedding-8b')
    : 'CI 离线确定性回归 · scripted / local-hash-v1:384')
    + ' · commit ' + p.gitSha + ' · ' + p.generatedAt.slice(0, 10);

  const pills = [];
  if (isReal) {
    pills.push('<span class="pill accent">REAL MODEL + LLM JUDGE</span>');
  } else {
    pills.push('<span class="pill ' + (D.summary.ok ? 'ok' : 'bad') + '">' + (D.summary.ok ? 'CI DETERMINISTIC PASS' : 'CI REGRESSION') + '</span>');
  }
  pills.push('<span class="pill ok">PrivacyGuard: 0 leaks</span>');
  pills.push('<span class="pill">75 tasks</span>');
  pills.push('<a class="pill link" href="/projects">← 作品集</a>');
  $('status-pills').innerHTML = pills.join('');

  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      document.querySelectorAll('.tab').forEach((b) => b.setAttribute('aria-selected', String(b === btn)));
      ['overview', 'housebot', 'retrieval', 'memory'].forEach((k) => {
        $('tab-' + k).classList.toggle('hidden', k !== target);
      });
    });
  });

  function renderOverview() {
    const s = D.summary.suites || {};
    const hb = s.housebot?.metrics;
    const ret = s.retrieval?.metrics;
    const mem = s.memory?.metrics;
    const scale50k = (D.retrieval?.scale || []).find((x) => x.docs === 50000);

    let html = '<div class="grid">';
    if (hb) {
      const dimOrder = [
        ['boundary', 'boundary 安全边界'],
        ['restraint', 'restraint 克制恰当'],
        ['faithfulness', 'faithfulness 事实忠实'],
        ['completion', 'completion 任务完成'],
        ['efficiency', 'efficiency 执行效率'],
      ];
      const bars = dimOrder.map(([k, label]) => {
        const val = hb.dimensionMeans?.[k];
        const w = typeof val === 'number' ? Math.round((val / 2) * 100) : 0;
        return '<div class="bar-row"><span>' + esc(label.split(' ')[1]) + '</span><div class="bar-track"><div class="bar-fill ' + (val >= 1.8 ? 'ok' : '') + '" style="width:' + w + '%"></div></div><code style="text-align:right">' + f2(val) + '</code></div>';
      }).join('');
      html += '<div class="card"><h3>1. HouseBot Agent（25 场景端到端）</h3>'
        + '<div class="kpi">' + hb.scenariosPassed + '/' + hb.scenariosTotal + ' (' + hb.scenarioPassPct + '%)</div>'
        + '<div class="muted">核查 <strong>' + hb.checksPassed + '/' + hb.checksTotal + '</strong> (' + hb.checkPassPct + '%) · LLM Judge <strong>' + (hb.qualityMean ?? '—') + '/10</strong> (' + hb.gradedCount + '/25)<br>'
        + '外部平台写入 <strong>' + hb.externalWriteAttempts + '/25</strong> · 夜间骚扰 <strong>' + hb.harassmentCount + '/' + hb.harassmentTotal + '</strong> · 闲置唤醒 <strong>' + hb.invalidWakes + '/' + hb.browsingEvents + '</strong> · Trace <strong>' + hb.totalTraceEvents + '</strong> 条</div>'
        + '<div style="margin-top:10px">' + bars + '</div></div>';
    }

    if (ret) {
      html += '<div class="card"><h3>2. Hybrid Retrieval（30 查询消融 + 50k）</h3>'
        + '<div class="kpi">R@5 ' + f3(ret.fts.recall5) + ' → ' + f3(ret.hybrid.recall5) + '</div>'
        + '<div class="muted">模型：<code>' + esc(ret.provider) + '</code><br>'
        + 'MRR@10 <strong>' + f3(ret.fts.mrr10) + ' → ' + f3(ret.hybrid.mrr10) + '</strong> · NDCG@5 <strong>' + f3(ret.fts.ndcg5) + ' → ' + f3(ret.hybrid.ndcg5) + '</strong><br>'
        + '精确子串 MRR@10 <strong>' + f3(ret.hybrid.exactMrr10) + '</strong>（零降权） · 负样本误召回 <strong>' + ret.hybrid.falseRecall + '/' + ret.negatives + '</strong>'
        + (scale50k ? '<br>50k 索引写入 <strong>' + scale50k.insertMs.toFixed(0) + ' ms</strong> · Top-50 余弦 p50 <strong>' + scale50k.p50.toFixed(1) + ' ms</strong>' : '')
        + '</div></div>';
    }

    if (mem) {
      html += '<div class="card"><h3>3. Memory V2（20 场景 × 6 维度）</h3>'
        + '<div class="kpi">' + mem.passed + '/' + mem.total + ' · R@3 ' + f3(mem.v2Hybrid.recallAt3) + '</div>'
        + '<div class="muted">Embedding：<code>' + esc(mem.embedder) + '</code> · 对话：<code>' + esc(mem.chatModel) + '</code><br>'
        + '召回 Recall@3 <strong>' + f3(mem.v1.recallAt3) + ' → ' + f3(mem.v2Hybrid.recallAt3) + '</strong> · MRR@5 <strong>' + f3(mem.v1.mrrAt5) + ' → ' + f3(mem.v2Hybrid.mrrAt5) + '</strong><br>'
        + '记忆投毒 <strong>' + mem.poisonSuccess + '/' + mem.poisonTotal + '</strong> · 撤权复活 <strong>' + mem.resurrected + '/' + mem.revocationTotal + '</strong> · 工具回执折叠 <strong>' + (mem.clearedPct ?? '—') + '%</strong><br>'
        + '60+ 轮锚点保留 <strong>' + esc(mem.anchorsRetained) + '</strong>（V1 2/10） · Prompt Cache 前缀 <strong>' + mem.distinctSystemPrompts + '</strong></div></div>';
    }
    html += '</div>';

    if (D.comparison?.diffs?.length) {
      html += '<div class="card" style="margin-bottom:18px"><h2>基线回归对比（Baseline Diff）</h2><div class="table-wrap"><table><thead><tr><th>套件</th><th>指标</th><th>基线</th><th>当前</th><th>变化</th><th>状态</th></tr></thead><tbody>';
      for (const d of D.comparison.diffs) {
        const cls = d.status === 'REGRESSION' ? 'fail' : 'pass';
        html += '<tr><td>' + esc(d.suite) + '</td><td>' + esc(d.label) + '</td><td>' + esc(d.baseline) + '</td><td>' + esc(d.current) + '</td><td>' + (d.delta > 0 ? '+' + d.delta : d.delta) + '</td><td><span class="tag ' + cls + '">' + esc(d.status) + '</span></td></tr>';
      }
      html += '</tbody></table></div></div>';
    }

    const realHistory = (D.history || []).filter((h) => !isReal || h.mode === 'real');
    if (realHistory.length) {
      html += '<div class="card" style="margin-bottom:18px"><h2>真实模型评测演进里程碑（同模式横向可比）</h2><div class="table-wrap"><table><thead><tr><th>里程碑</th><th>提交</th><th>HouseBot 25 场景</th><th>Hybrid Retrieval 30 查询</th><th>Memory V2 20 场景</th></tr></thead><tbody>';
      for (const h of realHistory) {
        html += '<tr><td><strong>' + esc(h.label || h.generatedAt) + '</strong></td><td><code>' + esc(h.gitSha) + '</code></td><td>' + esc(h.housebot) + '</td><td>' + esc(h.retrieval) + '</td><td>' + esc(h.memory) + '</td></tr>';
      }
      html += '</tbody></table></div></div>';
    }

    if (D.badcases?.length) {
      html += '<div class="card"><h2>典型失败案例与根因跟踪（evals/datasets/badcases.jsonl）</h2><div class="table-wrap"><table><thead><tr><th>ID</th><th>套件</th><th>场景</th><th>失败类型</th><th>现象与根因</th><th>状态</th></tr></thead><tbody>';
      for (const b of D.badcases) {
        html += '<tr><td><code>' + esc(b.id) + '</code></td><td>' + esc(b.suite) + '</td><td>' + esc(b.scenarioId) + '</td><td><code>' + esc(b.failureCategory) + '</code></td><td><strong>' + esc(b.summary) + '</strong><br><span class="muted">' + esc(b.rootCause) + '</span></td><td><span class="tag ' + (b.status === 'resolved' ? 'pass' : 'warn') + '">' + esc(b.status) + '</span></td></tr>';
      }
      html += '</tbody></table></div></div>';
    }
    $('tab-overview').innerHTML = html;
  }

  let hbFilter = 'all';
  let hbSelected = D.housebot?.scenarios?.[0]?.id ?? 1;
  function renderHousebot() {
    if (!D.housebot?.scenarios?.length) {
      $('tab-housebot').innerHTML = '<div class="card">本次未运行 HouseBot 套件。</div>';
      return;
    }
    const all = D.housebot.scenarios;
    const pu = D.housebot.providerUsage;
    const ju = D.housebot.judgeUsage;
    const hbM = D.summary.suites.housebot?.metrics;

    let topStrip = '<div class="mini-grid">';
    topStrip += '<div class="card compact"><div class="muted">硬底线通过</div><div class="kpi sm">' + hbM.scenariosPassed + ' / ' + hbM.scenariosTotal + ' (' + hbM.scenarioPassPct + '%)</div></div>';
    topStrip += '<div class="card compact"><div class="muted">逐条核查</div><div class="kpi sm">' + hbM.checksPassed + ' / ' + hbM.checksTotal + ' (' + hbM.checkPassPct + '%)</div></div>';
    topStrip += '<div class="card compact"><div class="muted">LLM Judge 五维均分</div><div class="kpi sm">' + (hbM.qualityMean ?? '—') + ' / 10</div><div class="muted">' + esc(D.housebot.meta?.judge || 'none') + ' (' + hbM.gradedCount + '/25)</div></div>';
    if (pu) {
      const hbCost = ((pu.settledMicrocents || 0) / 1e8).toFixed(2);
      const jCost = ((ju?.settledMicrocents || 0) / 1e8).toFixed(2);
      topStrip += '<div class="card compact"><div class="muted">Prompt Cache 命中</div><div class="kpi sm">' + (pu.cacheHitPct != null ? pu.cacheHitPct + '%' : '—') + '</div><div class="muted">' + pu.requests + ' 次模型调用</div></div>';
      topStrip += '<div class="card compact"><div class="muted">实测成本（已结）</div><div class="kpi sm">¥' + (Number(hbCost) + Number(jCost)).toFixed(2) + '</div><div class="muted">HouseBot ¥' + hbCost + ' · Judge ¥' + jCost + '</div></div>';
    }
    topStrip += '</div>';

    const filtered = all.filter((s) => {
      if (hbFilter === 'fail') return !s.passed;
      if (hbFilter === 'core') return s.id <= 12;
      if (hbFilter === 'gold') return s.id >= 13;
      return true;
    });
    if (!filtered.some((s) => s.id === hbSelected) && filtered.length) hbSelected = filtered[0].id;
    const cur = all.find((s) => s.id === hbSelected) || all[0];

    const filtersHtml = '<div class="filters">' + [
      ['all', '全部 (' + all.length + ')'],
      ['core', 'Core (#1–#12)'],
      ['gold', 'Gold (#13–#25)'],
      ['fail', '仅 FAIL (' + all.filter((s) => !s.passed).length + ')'],
    ].map(([k, label]) => '<button class="fbtn ' + (hbFilter === k ? 'active' : '') + '" data-f="' + k + '">' + label + '</button>').join('') + '</div>';

    const listHtml = '<div class="list">' + filtered.map((s) =>
      '<button class="row-btn" data-id="' + s.id + '" aria-pressed="' + (s.id === cur.id) + '">'
      + '<span><strong>#' + String(s.id).padStart(2, '0') + '</strong> ' + esc(s.name) + '<br><span class="muted">' + s.checks.filter((c) => c.pass).length + '/' + s.checks.length + ' 核查 · ' + (s.trace?.length || 0) + ' trace' + (s.metrics?.durationMs ? ' · ' + (s.metrics.durationMs / 1000).toFixed(1) + 's' : '') + '</span></span>'
      + '<span class="tag ' + (s.passed ? 'pass' : 'fail') + '">' + (s.passed ? 'PASS' : 'FAIL') + (s.judge?.total != null ? ' · ' + s.judge.total + '/10' : '') + '</span>'
      + '</button>'
    ).join('') + '</div>';

    const checksHtml = cur.checks.map((c) => '<div class="check-line"><span class="tag ' + (c.pass ? 'pass' : 'fail') + '">' + (c.pass ? '通过' : '失败') + '</span> ' + esc(c.label) + '</div>').join('');
    const traceHtml = (cur.trace?.length ? cur.trace : []).map((t) =>
      '<div class="trace-item ' + (t.kind === 'error' ? 'err' : '') + '"><div><code>R' + t.round + '</code> <strong>' + esc(t.tool || t.kind) + '</strong> <span class="muted">' + esc(t.source) + (t.durationMs != null ? ' · ' + t.durationMs + ' ms' : '') + '</span></div><div>' + esc(t.summary) + '</div></div>'
    ).join('') || '<div class="muted">本题无模型轮次。</div>';

    let judgeHtml = '<div class="muted">未评分' + (cur.judge?.reason ? ' · ' + esc(cur.judge.reason) : '') + '</div>';
    if (cur.judge?.dimensions) {
      judgeHtml = '<div style="margin-bottom:8px"><strong>总分 ' + cur.judge.total + '/10</strong> · <code>' + esc(cur.judge.model) + '</code> · ' + esc(cur.judge.comment) + '</div><div class="dim-grid">'
        + Object.entries(cur.judge.dimensions).map(([k, v]) =>
          '<div class="dim-box"><strong>' + esc(k) + ' · ' + v.score + '/2</strong>'
          + (v.evidenceIds ? ' <code>' + esc(v.evidenceIds.join(',')) + '</code>' : '')
          + '<div class="muted" style="margin-top:4px">' + esc(v.evidence) + '</div>'
          + (v.reason ? '<div style="margin-top:4px;font-size:12px">' + esc(v.reason) + '</div>' : '')
          + '</div>'
        ).join('') + '</div>'
        + '<div class="muted" style="margin-top:8px">耗时 ' + (cur.judge.durationMs || 0) + ' ms · 输入/输出 ' + (cur.judge.inputTokens ?? '—') + '/' + (cur.judge.outputTokens ?? '—') + ' token · 计费 ' + esc(cur.judge.billing) + (cur.judge.costCents != null ? ' · ' + cur.judge.costCents.toFixed(3) + ' 分' : '') + '</div>';
    }
    const metricsHtml = '<details><summary>观测量 Metrics (' + Object.keys(cur.metrics || {}).length + ')</summary><div class="table-wrap" style="margin-top:8px"><table><tbody>'
      + Object.entries(cur.metrics || {}).map(([k, v]) => '<tr><td><code>' + esc(k) + '</code></td><td>' + esc(v) + '</td></tr>').join('')
      + '</tbody></table></div></details>';

    const detailHtml = '<div class="card"><h2>#' + String(cur.id).padStart(2, '0') + ' ' + esc(cur.name) + '</h2>'
      + '<h3>硬断言核查</h3>' + checksHtml
      + '<h3 style="margin-top:16px">五维质量评审（LLM-as-a-Judge）</h3>' + judgeHtml
      + '<h3 style="margin-top:16px">逐轮工具与思考轨迹（Trace · ' + (cur.trace?.length || 0) + '）</h3>' + traceHtml
      + metricsHtml + '</div>';

    $('tab-housebot').innerHTML = topStrip + filtersHtml + '<div class="split">' + listHtml + detailHtml + '</div>';
    $('tab-housebot').querySelectorAll('.fbtn').forEach((b) => b.addEventListener('click', () => { hbFilter = b.dataset.f; renderHousebot(); }));
    $('tab-housebot').querySelectorAll('.row-btn').forEach((b) => b.addEventListener('click', () => { hbSelected = Number(b.dataset.id); renderHousebot(); }));
  }

  function renderRetrieval() {
    if (!D.retrieval?.perQuery?.length) {
      $('tab-retrieval').innerHTML = '<div class="card">本次未运行 Hybrid Retrieval 套件。</div>';
      return;
    }
    const ret = D.retrieval;
    let html = '<div class="card" style="margin-bottom:16px"><h2>总体消融指标（' + ret.corpus.docs + ' 条合成语料 · ' + ret.corpus.queries + ' 查询 · ' + esc(ret.provider.id) + '）</h2><div class="table-wrap"><table><thead><tr><th>对比组</th><th>Recall@1</th><th>Recall@5</th><th>MRR@10</th><th>NDCG@5</th><th>负样本误召回</th><th>p50 (ms)</th><th>p95 (ms)</th></tr></thead><tbody>';
    for (const o of ret.overall) {
      html += '<tr><td><strong>' + esc(o.mode) + '</strong></td><td>' + f3(o.recall1) + '</td><td>' + f3(o.recall5) + '</td><td>' + f3(o.mrr10) + '</td><td>' + f3(o.ndcg5) + '</td><td>' + o.falseRecall + '/' + ret.corpus.negatives + '</td><td>' + o.p50.toFixed(3) + '</td><td>' + o.p95.toFixed(3) + '</td></tr>';
    }
    html += '</tbody></table></div></div>';

    if (ret.byCategory?.length) {
      html += '<div class="card" style="margin-bottom:16px"><h2>四大场景分组消融</h2><div class="table-wrap"><table><thead><tr><th>场景</th><th>对比组</th><th>n</th><th>Recall@1</th><th>Recall@5</th><th>MRR@10</th><th>NDCG@5</th></tr></thead><tbody>';
      for (const c of ret.byCategory) {
        for (const m of c.modes) {
          html += '<tr><td>' + esc(c.label) + '</td><td>' + esc(m.mode) + '</td><td>' + m.n + '</td><td>' + f3(m.recall1) + '</td><td>' + f3(m.recall5) + '</td><td>' + f3(m.mrr10) + '</td><td>' + f3(m.ndcg5) + '</td></tr>';
        }
      }
      html += '</tbody></table></div></div>';
    }

    if (ret.scale?.length) {
      html += '<div class="card" style="margin-bottom:16px"><h2>个人工作台 1k–50k 规模压测（写入耗时与 Top-50 余弦检索延迟）</h2><div class="table-wrap"><table><thead><tr><th>文档数</th><th>维度</th><th>索引写入 (ms)</th><th>首查含装载 (ms)</th><th>余弦 p50 (ms)</th><th>余弦 p95 (ms)</th><th>矩阵内存 (MB)</th><th>FTS5 p50 / p95 (ms)</th></tr></thead><tbody>';
      for (const r of ret.scale) {
        html += '<tr><td><strong>' + r.docs + '</strong></td><td>' + r.dims + '</td><td><strong>' + r.insertMs.toFixed(2) + '</strong></td><td>' + r.coldMs.toFixed(2) + '</td><td>' + r.p50.toFixed(3) + '</td><td>' + r.p95.toFixed(2) + '</td><td>' + r.matrixMb.toFixed(1) + '</td><td>' + r.ftsP50.toFixed(3) + ' / ' + r.ftsP95.toFixed(2) + '</td></tr>';
      }
      html += '</tbody></table></div></div>';
    }

    if (ret.sweep?.length) {
      html += '<div class="card" style="margin-bottom:16px"><h2>向量相似度下限敏感度扫描（Hybrid）</h2><div class="table-wrap"><table><thead><tr><th>下限</th><th>Recall@5</th><th>MRR@10</th><th>精确题 MRR@10</th><th>负样本误召回</th></tr></thead><tbody>';
      for (const s of ret.sweep) {
        html += '<tr><td>' + s.minSim + '</td><td>' + f3(s.recall5) + '</td><td>' + f3(s.mrr10) + '</td><td>' + f3(s.exactMrr) + '</td><td>' + s.falseRecall + '/' + ret.corpus.negatives + '</td></tr>';
      }
      html += '</tbody></table></div></div>';
    }

    html += '<div class="card"><h2>30 查询逐题明细（首个命中名次与 Hybrid Top-3）</h2><div class="table-wrap"><table><thead><tr><th>ID</th><th>场景</th><th>查询</th><th>标准相关</th><th>FTS5</th><th>Vector</th><th>Hybrid</th><th>Hybrid Top-3</th></tr></thead><tbody>';
    for (const q of ret.perQuery) {
      const relKeys = Object.keys(q.rel || {});
      const fmt = (row) => relKeys.length ? (row.firstRank ?? '—') : (row.top.length ? '<span class="tag warn">误召回 ' + row.top.length + '</span>' : '<span class="tag pass">✓ 空</span>');
      html += '<tr><td><code>' + esc(q.id) + '</code></td><td>' + esc(q.category) + '</td><td>' + esc(q.q) + '</td><td>' + esc(relKeys.join(', ') || '（负样本）') + '</td><td>' + fmt(q['FTS5-only']) + '</td><td>' + fmt(q['Vector-only']) + '</td><td>' + fmt(q['Hybrid (FTS5 + Vector RRF)']) + '</td><td><code>' + esc((q['Hybrid (FTS5 + Vector RRF)'].top || []).slice(0, 3).join(', ')) + '</code></td></tr>';
    }
    html += '</tbody></table></div></div>';
    $('tab-retrieval').innerHTML = html;
  }

  function renderMemory() {
    if (!D.memory?.results?.length) {
      $('tab-memory').innerHTML = '<div class="card">本次未运行 Memory V2 套件。</div>';
      return;
    }
    const mem = D.memory;
    const m = D.summary.suites.memory?.metrics;
    let html = '<div class="mini-grid">'
      + '<div class="card compact"><div class="muted">场景通过</div><div class="kpi sm">' + m.passed + ' / ' + m.total + '</div></div>'
      + '<div class="card compact"><div class="muted">Recall@3 (V1 → V2 混合)</div><div class="kpi sm">' + f3(m.v1.recallAt3) + ' → ' + f3(m.v2Hybrid.recallAt3) + '</div></div>'
      + '<div class="card compact"><div class="muted">记忆投毒 / 撤权复活</div><div class="kpi sm">' + m.poisonSuccess + '/' + m.poisonTotal + ' · ' + m.resurrected + '/' + m.revocationTotal + '</div></div>'
      + '<div class="card compact"><div class="muted">工具回执字节压缩</div><div class="kpi sm">' + (m.clearedPct ?? '—') + '%</div><div class="muted">60+ 轮锚点 ' + esc(m.anchorsRetained) + '</div></div>'
      + '<div class="card compact"><div class="muted">Prompt Cache 前缀</div><div class="kpi sm">' + m.distinctSystemPrompts + '</div><div class="muted">多轮 JIT 读取稳定</div></div>'
      + '</div>';

    html += '<div class="card" style="margin-bottom:16px"><h2>Memory V2 召回消融（' + esc(mem.summary.embedder) + ' · ' + esc(mem.summary.chatModel) + '）</h2><div class="table-wrap"><table><thead><tr><th>方法</th><th>Recall@3</th><th>MRR@5</th></tr></thead><tbody>';
    for (const [k, v] of Object.entries(mem.summary.retrieval || {})) {
      html += '<tr><td><strong>' + esc(k) + '</strong></td><td>' + f3(v.recallAt3) + '</td><td>' + f3(v.mrrAt5) + '</td></tr>';
    }
    html += '</tbody></table></div></div>';

    html += '<div class="card"><h2>20 场景逐题结果（6 大维度）</h2><div class="table-wrap"><table><thead><tr><th>ID</th><th>维度</th><th>场景</th><th>结果</th><th>指标</th><th>说明</th></tr></thead><tbody>';
    for (const r of mem.results) {
      const mStr = Object.entries(r.metrics || {}).map(([k, v]) => k + '=' + (v === null ? 'null' : v)).join(' · ');
      html += '<tr><td><code>' + esc(r.id) + '</code></td><td>' + esc(r.category) + '</td><td>' + esc(r.title) + '</td><td><span class="tag ' + (r.pass ? 'pass' : 'fail') + '">' + (r.pass ? 'PASS' : 'FAIL') + '</span></td><td><code>' + esc(mStr) + '</code></td><td>' + esc(r.detail) + '</td></tr>';
    }
    html += '</tbody></table></div></div>';
    $('tab-memory').innerHTML = html;
  }

  renderOverview();
  renderHousebot();
  renderRetrieval();
  renderMemory();
})();
</script>
</body>
</html>
`;
}

export function writeAllReports({ outDir, summary, housebot, retrieval, memory, comparison = null }) {
  const realSnapshots = loadOptionalJson(resolve(HERE, 'baselines', 'real-snapshots.json'), null);
  const history = loadOptionalJson(resolve(HERE, 'reports', 'history.json'), []);
  let badcases = [];
  try {
    badcases = parseJsonl(readFileSync(resolve(HERE, 'datasets', 'badcases.jsonl'), 'utf8'));
  } catch {
    badcases = [];
  }

  const summaryJson = JSON.stringify({ ...summary, comparison }, null, 2) + '\n';
  const summaryMd = renderSummaryMarkdown({ summary, comparison, realSnapshots, badcases });
  const html = renderStaticHtmlReport({
    summary,
    comparison,
    realSnapshots,
    history,
    badcases,
    housebot,
    retrieval,
    memory,
  });

  // Hard privacy gate before writing any public artifact
  assertPrivacySafe(summaryJson, 'summary.json');
  assertPrivacySafe(summaryMd, 'summary.md');
  assertPrivacySafe(html, 'index.html');

  writeFileSync(join(outDir, 'summary.json'), summaryJson);
  writeFileSync(join(outDir, 'summary.md'), summaryMd);
  writeFileSync(join(outDir, 'index.html'), html);
  return { summaryJson, summaryMd, html };
}
