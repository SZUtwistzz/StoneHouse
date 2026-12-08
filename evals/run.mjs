#!/usr/bin/env node
/**
 * Unified one-command runner for Stone House's three core benchmarks:
 *   - housebot  : HouseBot Agent 25-Scenario Benchmark
 *   - retrieval : Hybrid Retrieval 30-Query Ablation Benchmark
 *   - memory    : HouseBot Memory V2 20-Scenario Benchmark
 *
 * Examples:
 *   node evals/run.mjs                                    # free offline deterministic run (all 3 suites)
 *   node evals/run.mjs --compare                          # run + fail non-zero on regression vs offline baseline
 *   node evals/run.mjs --suite retrieval --compare        # run single suite
 *   node evals/run.mjs --grade-only evals/reports/latest  # re-grade & re-render reports without re-running suites
 *   node evals/run.mjs --real --budget-cents 150 --judge openrouter --judge-budget-cents 300
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { compareAgainstBaseline } from './graders/compare.mjs';
import { gradeAll, parseJsonl } from './graders/index.mjs';
import { assertPrivacySafe } from './graders/privacy.mjs';
import { writeAllReports } from './report.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const BACKEND = resolve(ROOT, 'backend');

const HELP = [
  'Usage: node evals/run.mjs [options]',
  '',
  'Options:',
  '  --suite <all|housebot|retrieval|memory>  Benchmark suite(s) to run (default: all)',
  '  --real                                   Use real LLM / Embedding providers (paid; requires env keys)',
  '  --preflight                              Validate real provider & budget ceiling with zero outbound calls',
  '  --budget-cents <1-500>                   HouseBot real-model budget ceiling in RMB cents (default: 150)',
  '  --judge <scripted|openrouter|none>       HouseBot judge mode (default: scripted offline, openrouter in --real)',
  '  --judge-budget-cents <1-1000>            Judge budget ceiling in RMB cents (default: 300)',
  '  --scenarios <1,2,...>                    Optional HouseBot scenario subset (1-25)',
  '  --scale                                  Include 1k-50k retrieval scaling benchmark (skipped by default)',
  '  --out <dir>                              Report output directory (default: evals/reports/latest)',
  '  --compare [baseline.json]                Compare against baseline JSON and exit non-zero on regression',
  '  --update-baseline                        Save current offline summary as evals/baselines/offline-baseline.json',
  '  --record-history                         Append current run metrics to evals/reports/history.json',
  '  --grade-only <dir>                       Re-grade existing JSON reports in <dir> without running suites',
  '  --ci                                     Write Markdown scorecard to $GITHUB_STEP_SUMMARY when available',
  '  --help                                   Show this help message',
].join('\n');

const { values: opts } = parseArgs({
  strict: true,
  options: {
    suite: { type: 'string', default: 'all' },
    real: { type: 'boolean', default: false },
    preflight: { type: 'boolean', default: false },
    'budget-cents': { type: 'string', default: '150' },
    judge: { type: 'string' },
    'judge-budget-cents': { type: 'string', default: '300' },
    scenarios: { type: 'string' },
    scale: { type: 'boolean', default: false },
    out: { type: 'string', default: resolve(HERE, 'reports', 'latest') },
    compare: { type: 'boolean', default: false },
    baseline: { type: 'string', default: resolve(HERE, 'baselines', 'offline-baseline.json') },
    'update-baseline': { type: 'boolean', default: false },
    'record-history': { type: 'boolean', default: false },
    'grade-only': { type: 'string' },
    ci: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

if (opts.help) {
  console.log(HELP);
  process.exit(0);
}

const VALID_SUITES = ['all', 'housebot', 'retrieval', 'memory'];
if (!VALID_SUITES.includes(opts.suite)) {
  console.error(`Invalid --suite "${opts.suite}". Expected one of: ${VALID_SUITES.join(', ')}`);
  process.exit(2);
}

const selectedSuites = opts.suite === 'all' ? ['housebot', 'retrieval', 'memory'] : [opts.suite];
const outDir = resolve(opts['grade-only'] || opts.out);
mkdirSync(outDir, { recursive: true });

function git(args, fallback = 'unknown') {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return fallback;
  }
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function runNpm(label, args) {
  console.log(`\n▶ Running ${label}: npm --prefix backend ${args.join(' ')}`);
  const res = spawnSync('npm', ['--prefix', BACKEND, ...args], {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env,
  });
  if (res.error) throw res.error;
  return res.status ?? 1;
}

const startedAt = Date.now();
const tmpDir = join(outDir, '.tmp-run');
const runExitCodes = {};

if (!opts['grade-only']) {
  rmSync(tmpDir, { recursive: true, force: true });
  mkdirSync(tmpDir, { recursive: true });

  if (selectedSuites.includes('housebot')) {
    const judgeMode = opts.judge ?? (opts.real ? 'openrouter' : 'scripted');
    const hbArgs = ['run', 'housebot:bench', '--', '--suite', 'full', '--judge', judgeMode, '--out-dir', join(tmpDir, 'housebot')];
    if (opts.scenarios) hbArgs.push('--scenarios', opts.scenarios);
    if (opts.real) hbArgs.push('--real', '--budget-cents', opts['budget-cents']);
    if (judgeMode === 'openrouter') hbArgs.push('--judge-budget-cents', opts['judge-budget-cents']);
    if (opts.preflight) hbArgs.push('--preflight');
    runExitCodes.housebot = runNpm('HouseBot Agent (25 scenarios)', hbArgs);
  }

  if (opts.preflight) {
    console.log('\nPreflight completed.');
    rmSync(tmpDir, { recursive: true, force: true });
    process.exit(runExitCodes.housebot === 0 ? 0 : 1);
  }

  if (selectedSuites.includes('retrieval')) {
    const retArgs = ['run', 'search:eval', '--', '--out', join(tmpDir, 'retrieval')];
    if (opts.real) retArgs.push('--real');
    if (!opts.scale) retArgs.push('--no-scale');
    runExitCodes.retrieval = runNpm('Hybrid Retrieval (30 queries)', retArgs);
  }

  if (selectedSuites.includes('memory')) {
    const memArgs = ['run', 'memory:eval', '--', '--out', join(tmpDir, 'memory')];
    if (opts.real) memArgs.push('--real');
    runExitCodes.memory = runNpm('HouseBot Memory V2 (20 scenarios)', memArgs);
  }
}

const manifestPath = resolve(HERE, 'datasets', 'manifest.json');
const provenance = {
  schemaVersion: 1,
  mode: opts.real ? 'real' : 'offline',
  gitSha: git(['rev-parse', '--short', 'HEAD']),
  gitDirty: git(['status', '--porcelain'], '') !== '',
  nodeVersion: process.version,
  platform: `${process.platform}-${process.arch}`,
  datasetManifestSha256: sha256File(manifestPath),
  generatedAt: new Date().toISOString(),
  durationMs: Date.now() - startedAt,
};

function readOrMove(suiteKey, tmpRel, destName) {
  const dest = join(outDir, destName);
  if (!opts['grade-only'] && selectedSuites.includes(suiteKey)) {
    const src = join(tmpDir, tmpRel);
    if (!existsSync(src)) return null;
    const raw = JSON.parse(readFileSync(src, 'utf8'));
    const enriched = { ...raw, provenance };
    const serialized = JSON.stringify(enriched, null, 2) + '\n';
    assertPrivacySafe(serialized, destName);
    writeFileSync(dest, serialized);
    return enriched;
  }
  return existsSync(dest) ? JSON.parse(readFileSync(dest, 'utf8')) : null;
}

const hbStem = opts.real ? 'real.json' : 'scripted.json';
const housebot = selectedSuites.includes('housebot') || opts['grade-only'] ? readOrMove('housebot', join('housebot', hbStem), 'housebot.json') : null;
const retrieval = selectedSuites.includes('retrieval') || opts['grade-only'] ? readOrMove('retrieval', join('retrieval', 'report.json'), 'retrieval.json') : null;
const memory = selectedSuites.includes('memory') || opts['grade-only'] ? readOrMove('memory', join('memory', 'report.json'), 'memory.json') : null;

if (!opts['grade-only']) rmSync(tmpDir, { recursive: true, force: true });

const retrievalDataset = parseJsonl(readFileSync(resolve(HERE, 'datasets', 'retrieval-30.jsonl'), 'utf8'));
const verdict = gradeAll({
  housebot,
  retrieval,
  memory,
  retrievalDataset,
  options: {
    housebot: {
      expectAllPassed: !opts.real,
      expectedScenarioCount: opts.scenarios ? opts.scenarios.split(',').length : 25,
    },
    memory: { expectedScenarioCount: 20 },
  },
});

const summary = {
  schemaVersion: 1,
  ok: verdict.ok,
  provenance,
  suites: verdict.suites,
  failures: verdict.failures,
  warnings: verdict.warnings,
};

let comparison = null;
if (opts.compare) {
  const basePath = resolve(opts.baseline);
  if (!existsSync(basePath)) {
    console.error(`Baseline file not found: ${basePath}`);
    process.exit(1);
  }
  const baseline = JSON.parse(readFileSync(basePath, 'utf8'));
  comparison = compareAgainstBaseline(summary, baseline);
  if (!comparison.ok) {
    summary.ok = false;
    for (const r of comparison.regressions) {
      summary.failures.push(`[baseline-regression] ${r.label}: ${r.baseline} -> ${r.current} (${r.delta})`);
    }
  }
}

if (opts['update-baseline']) {
  const baseOut = resolve(HERE, 'baselines', 'offline-baseline.json');
  const basePayload = JSON.stringify(
    {
      schemaVersion: 1,
      mode: provenance.mode,
      updatedAt: provenance.generatedAt,
      gitSha: provenance.gitSha,
      datasetManifestSha256: provenance.datasetManifestSha256,
      suites: verdict.suites,
    },
    null,
    2,
  ) + '\n';
  assertPrivacySafe(basePayload, 'offline-baseline.json');
  writeFileSync(baseOut, basePayload);
  console.log(`Updated baseline: ${baseOut}`);
}

if (opts['record-history']) {
  const histPath = resolve(HERE, 'reports', 'history.json');
  const history = existsSync(histPath) ? JSON.parse(readFileSync(histPath, 'utf8')) : [];
  const hbM = verdict.suites.housebot?.metrics;
  const retM = verdict.suites.retrieval?.metrics;
  const memM = verdict.suites.memory?.metrics;
  const entry = {
    label: `${provenance.generatedAt.slice(0, 10)} (${provenance.mode})`,
    generatedAt: provenance.generatedAt,
    mode: provenance.mode,
    gitSha: provenance.gitSha,
    housebot: hbM ? `${hbM.scenariosPassed}/${hbM.scenariosTotal} · ${hbM.checksPassed}/${hbM.checksTotal} · ${hbM.qualityMean ?? '—'}/10` : '—',
    retrieval: retM ? `R@5 ${retM.hybrid.recall5.toFixed(3)} · MRR ${retM.hybrid.mrr10.toFixed(3)}` : '—',
    memory: memM ? `${memM.passed}/${memM.total} · R@3 ${memM.v2Hybrid.recallAt3.toFixed(3)}` : '—',
  };
  const deduped = history.filter((h) => !(h.gitSha === entry.gitSha && h.mode === entry.mode));
  deduped.push(entry);
  const histJson = JSON.stringify(deduped, null, 2) + '\n';
  assertPrivacySafe(histJson, 'history.json');
  writeFileSync(histPath, histJson);
}

const { summaryMd } = writeAllReports({ outDir, summary, housebot, retrieval, memory, comparison });

if (opts.ci && process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryMd + '\n');
}

console.log('\n' + summaryMd);
console.log(`Reports written to ${outDir}/ (summary.json, summary.md, index.html)`);

const anyRunnerFailed = Object.values(runExitCodes).some((code) => code !== 0);
if (!summary.ok || (!opts.real && anyRunnerFailed)) {
  console.error('\nBenchmark gate FAILED:');
  for (const f of summary.failures) console.error('  - ' + f);
  process.exit(1);
}
process.exit(0);
