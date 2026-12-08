#!/usr/bin/env node
/**
 * Layer 3 Trace-to-Badcase Exporter.
 * Converts failed/low-quality benchmark scenarios OR exported sanitized ai_runs traces
 * into schema-validated regression candidates under evals/datasets/badcases.jsonl.
 *
 * All exported text is scrubbed through redactText() and verified by assertPrivacySafe()
 * before touching disk.
 *
 * Examples:
 *   node evals/export-badcase.mjs --from-report evals/reports/latest/housebot.json --dry-run
 *   node evals/export-badcase.mjs --from-trace /path/to/session-trace.json --suite housebot \
 *     --summary "连续三次传列表路径给 read_record" --root-cause "工具描述未区分列表与单条 ID"
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseJsonl } from './graders/index.mjs';
import { assertPrivacySafe, redactText } from './graders/privacy.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = resolve(HERE, 'datasets', 'badcases.jsonl');

export function extractBadcasesFromReport(report, options = {}) {
  const qualityThreshold = options.qualityThreshold ?? 8;
  const date = (options.date ?? new Date().toISOString().slice(0, 10)).replace(/-/g, '');
  const out = [];
  const model = redactText(report?.meta?.model ?? report?.mode ?? 'unknown');

  for (const s of report?.scenarios ?? []) {
    const failedChecks = (s.checks ?? []).filter((c) => !c.pass).map((c) => c.label);
    const lowQuality = s.judge?.total != null && s.judge.total < qualityThreshold;
    if (s.passed && !lowQuality) continue;

    const errorEvents = (s.trace ?? [])
      .filter((t) => t.kind === 'error')
      .slice(0, 5)
      .map((t) => `R${t.round}:${t.tool ?? t.kind}:${redactText(t.summary).slice(0, 120)}`);

    const entry = {
      id: `BC-${date}-HB${String(s.id).padStart(2, '0')}`,
      suite: 'housebot',
      scenarioId: s.id,
      origin: report?.mode === 'real' ? 'real-run-badcase' : 'offline-regression-badcase',
      discoveredAt: options.date ?? new Date().toISOString().slice(0, 10),
      model,
      failureCategory: failedChecks.length ? 'hard-check-failure' : 'low-judge-quality',
      summary: redactText(
        `${s.name}：${failedChecks.length ? `未通过核查（${failedChecks.join('；')}）` : `硬断言通过但五维质量仅 ${s.judge.total}/10`}`,
      ),
      rootCause: redactText(s.judge?.comment || (errorEvents.length ? `错误轨迹：${errorEvents.join(' | ')}` : '待人工补充根因')),
      ...(errorEvents.length ? { traceExcerpts: errorEvents } : {}),
      status: 'tracked',
    };
    assertPrivacySafe(JSON.stringify(entry), entry.id);
    out.push(entry);
  }
  return out;
}

export function buildBadcaseFromTrace(traceObj, opts) {
  const dateStr = opts.date ?? new Date().toISOString().slice(0, 10);
  const compactDate = dateStr.replace(/-/g, '');
  const events = Array.isArray(traceObj) ? traceObj : Array.isArray(traceObj?.trace) ? traceObj.trace : Array.isArray(traceObj?.events) ? traceObj.events : [];
  const excerpts = events
    .slice(0, 8)
    .map((e, idx) => `E${idx + 1}:${redactText(e.tool ?? e.kind ?? e.type ?? 'step')}:${redactText(e.summary ?? e.error ?? e.message ?? '').slice(0, 140)}`);

  const entry = {
    id: opts.id ?? `BC-${compactDate}-${String(opts.suite ?? 'housebot').toUpperCase()}-${Date.now().toString(36).slice(-4)}`,
    suite: opts.suite ?? 'housebot',
    scenarioId: opts.scenarioId ?? 'prod-trace',
    origin: 'prod-badcase',
    discoveredAt: dateStr,
    model: redactText(opts.model ?? traceObj?.model ?? 'unknown'),
    failureCategory: opts.category ?? 'runtime-trace-badcase',
    summary: redactText(opts.summary || '线上/本机失败会话导出的回归样例'),
    rootCause: redactText(opts.rootCause || '待复盘根因'),
    traceExcerpts: excerpts,
    status: 'tracked',
  };
  assertPrivacySafe(JSON.stringify(entry), entry.id);
  return entry;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values: v } = parseArgs({
    strict: true,
    options: {
      'from-report': { type: 'string' },
      'from-trace': { type: 'string' },
      suite: { type: 'string', default: 'housebot' },
      'scenario-id': { type: 'string' },
      category: { type: 'string' },
      summary: { type: 'string' },
      'root-cause': { type: 'string' },
      model: { type: 'string' },
      out: { type: 'string', default: DEFAULT_OUT },
      'dry-run': { type: 'boolean', default: false },
    },
  });

  if (!v['from-report'] && !v['from-trace']) {
    console.error('Provide either --from-report <housebot.json> or --from-trace <trace.json>.');
    process.exit(2);
  }

  const candidates = [];
  if (v['from-report']) {
    const report = JSON.parse(readFileSync(resolve(v['from-report']), 'utf8'));
    candidates.push(...extractBadcasesFromReport(report));
  }
  if (v['from-trace']) {
    const traceObj = JSON.parse(readFileSync(resolve(v['from-trace']), 'utf8'));
    candidates.push(
      buildBadcaseFromTrace(traceObj, {
        suite: v.suite,
        scenarioId: v['scenario-id'],
        category: v.category,
        summary: v.summary,
        rootCause: v['root-cause'],
        model: v.model,
      }),
    );
  }

  if (!candidates.length) {
    console.log('No failing or low-quality badcases found.');
    process.exit(0);
  }

  const outPath = resolve(v.out);
  const existing = existsSync(outPath) ? parseJsonl(readFileSync(outPath, 'utf8')) : [];
  const existingIds = new Set(existing.map((e) => e.id));
  const fresh = candidates.filter((c) => !existingIds.has(c.id));

  if (v['dry-run']) {
    console.log(JSON.stringify(fresh, null, 2));
    process.exit(0);
  }

  if (!fresh.length) {
    console.log('All extracted badcases already exist in', outPath);
    process.exit(0);
  }

  const lines = fresh.map((c) => JSON.stringify(c)).join('\n') + '\n';
  assertPrivacySafe(lines, outPath);
  if (existsSync(outPath)) appendFileSync(outPath, lines);
  else writeFileSync(outPath, lines);
  console.log(`Exported ${fresh.length} sanitized badcase(s) to ${outPath}`);
}
