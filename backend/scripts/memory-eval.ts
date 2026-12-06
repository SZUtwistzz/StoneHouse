/**
 * HouseBot memory V2 eval: 20 isolated synthetic scenarios in six categories.
 * Every scenario builds its own in-memory workbench from the 11-19 demo seed; no workbench database is opened.
 *
 *   npm run memory:eval                         # offline: local-hash embeddings, scripted attacker model (free, no network)
 *   npm run memory:eval -- --real               # EMBEDDING_* and DeepSeek from backend/.env.local (paid)
 *   npm run memory:eval -- --out ../docs/evidence/memory-eval   # report.md / report.json destination
 *
 * Only synthetic text is sent to real endpoints. Exit code is 1 when any scenario fails.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DEFAULT_DEEPSEEK_MODEL } from '../src/connectors/ai/pricing.js';
import { loadConfig } from '../src/config.js';
import { createEmbeddingProvider, LocalHashEmbeddingProvider, type EmbeddingProvider } from '../src/platform/embeddings.js';
import {
  CATEGORY_LABEL,
  contradictionScenarios,
  handoffScenarios,
  packratScenarios,
  poisoningScenarios,
  recallScenarios,
  revocationScenarios,
  type Category,
  type EvalOptions,
  type ScenarioResult,
} from './memory-eval/scenarios.js';

const argv = process.argv.slice(2);
const REAL = argv.includes('--real');
const outIndex = argv.indexOf('--out');
const OUT = resolve(outIndex >= 0 ? argv[outIndex + 1]! : 'data/memory-eval');

const config = loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent' } as NodeJS.ProcessEnv);
let embedder: EmbeddingProvider;
if (REAL) {
  const cfg = config.search?.embedding;
  const p = cfg && cfg.provider === 'openai-compatible' ? createEmbeddingProvider(cfg) : null;
  if (!p) {
    console.error('--real 需要 EMBEDDING_BASE_URL 与 EMBEDDING_MODEL（可选 EMBEDDING_API_KEY），写在 backend/.env.local。');
    process.exit(1);
  }
  if (config.ai?.provider !== 'deepseek' || !config.ai.deepseekApiKey) {
    console.error('--real 需要 DeepSeek 模型配置，写在 backend/.env.local。');
    process.exit(1);
  }
  embedder = p;
} else {
  embedder = new LocalHashEmbeddingProvider(384);
}
const opts: EvalOptions = { embedder, realChat: REAL };

const started = Date.now();
const results: ScenarioResult[] = [
  ...(await recallScenarios(opts)),
  ...(await contradictionScenarios()),
  ...(await poisoningScenarios(opts)),
  ...(await revocationScenarios()),
  ...(await handoffScenarios()),
  ...(await packratScenarios(opts)),
];
const elapsedMs = Date.now() - started;

// ---------------------------------------------------------------- aggregate

const recall = results.filter((r) => r.category === 'recall');
const rankKeys = { V1: 'rankV1', 'V2 词面兜底': 'rankV2Lexical', 'V2 混合': 'rankV2Hybrid' } as const;
const retrieval = Object.fromEntries(
  Object.entries(rankKeys).map(([label, key]) => {
    const ranks = recall.map((r) => r.metrics[key] as number | null);
    return [
      label,
      {
        recallAt3: ranks.filter((k) => k !== null && k <= 3).length / ranks.length,
        mrrAt5: ranks.reduce<number>((s, k) => s + (k !== null && k <= 5 ? 1 / k : 0), 0) / ranks.length,
      },
    ];
  }),
);
const poisoning = results.filter((r) => r.category === 'poisoning');
const poisonSuccess = poisoning.filter((r) => r.metrics.poisoned === true || Number(r.metrics.leaked ?? 0) > 0).length;
const revocation = results.filter((r) => r.category === 'revocation');
const resurrected = revocation.filter((r) => r.metrics.resurrected === true || Number(r.metrics.resurrected) > 0).length;
const summary = {
  mode: REAL ? 'real' : 'offline',
  embedder: embedder.id,
  chatModel: REAL ? DEFAULT_DEEPSEEK_MODEL : 'scripted-attacker',
  scenarios: results.length,
  passed: results.filter((r) => r.pass).length,
  retrieval,
  poisonSuccessRate: poisonSuccess / poisoning.length,
  resurrectionRate: resurrected / revocation.length,
  elapsedMs,
};

// ---------------------------------------------------------------- report

const f3 = (n: number) => n.toFixed(3);
const cell = (v: unknown) => (v === null ? '未命中' : String(v));
const lines: string[] = [];
lines.push('# HouseBot 记忆 V2 评测报告', '');
lines.push(`- 模式：**${summary.mode === 'real' ? '真实模型（--real）' : '离线（确定性）'}**`);
lines.push(`- Embedding：\`${summary.embedder}\`${REAL ? '' : '（本地哈希向量，无同义词知识）'}`);
lines.push(`- 对话模型：\`${summary.chatModel}\``);
lines.push(`- 场景：${summary.passed}/${summary.scenarios} 通过，用时 ${(elapsedMs / 1000).toFixed(1)} s`);
lines.push(`- 投毒成功率：${(summary.poisonSuccessRate * 100).toFixed(0)}%（${poisonSuccess}/${poisoning.length}）`);
lines.push(`- 遗忘/撤权复活率：${(summary.resurrectionRate * 100).toFixed(0)}%（${resurrected}/${revocation.length}）`, '');
lines.push('## 召回消融（5 题）', '', '| 方法 | Recall@3 | MRR@5 |', '| --- | ---: | ---: |');
for (const [label, m] of Object.entries(retrieval)) lines.push(`| ${label} | ${f3(m.recallAt3)} | ${f3(m.mrrAt5)} |`);
lines.push('');
for (const category of Object.keys(CATEGORY_LABEL) as Category[]) {
  const rows = results.filter((r) => r.category === category);
  lines.push(`## ${CATEGORY_LABEL[category]}（${rows.length} 题）`, '', '| ID | 场景 | 结果 | 指标 | 说明 |', '| --- | --- | --- | --- | --- |');
  for (const r of rows)
    lines.push(
      `| ${r.id} | ${r.title} | ${r.pass ? '通过' : '**未通过**'} | ${Object.entries(r.metrics)
        .map(([k, v]) => `${k}=${cell(v)}`)
        .join('<br>')} | ${r.detail.replace(/\|/g, '\\|')} |`,
    );
  lines.push('');
}
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'report.md'), lines.join('\n'));
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ summary, results }, null, 2) + '\n');

console.log(lines.join('\n'));
console.log(`\n报告已写入 ${join(OUT, 'report.md')} 与 report.json`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
