/**
 * Automated Asset Quality, Traceability & Zero-PII Audit for Stone House Demo Assets.
 *
 * Verifies:
 * 1. Technical video/GIF gates via ffprobe (size <= 5 MB per GIF, fps >= 15, yuv420p, faststart moov).
 * 2. Real-execution traceability (non-empty trace.json with real LLM token charges & tool/audit rows).
 * 3. Zero-PII & zero-secret leak scan across Showcase SQLite DB, all trace JSONs, and DOM snapshots.
 *
 * Outputs:
 * - docs/assets/demo/AUDIT_REPORT.md
 * - docs/assets/demo/README_EMBED.md
 */
import { execFileSync } from 'node:child_process';
import { existsSync, openSync, readFileSync, readSync, closeSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');
const demoDir = resolve(process.argv[2] || join(repoRoot, 'docs/assets/demo'));
const workDir = resolve(repoRoot, '.showcase-tmp/work');

const FORBIDDEN_PATTERNS = [
  { name: 'production_domain', re: /stonehousedesk\.cn/gi },
  { name: 'real_api_key', re: /\bsk-[A-Za-z0-9]{12,}\b/g },
  { name: 'anthropic_key', re: /\bsk-ant-[A-Za-z0-9_-]{10,}\b/g },
  { name: 'bearer_token', re: /Bearer\s+[A-Za-z0-9._-]{20,}/g },
  { name: 'private_mount', re: /\/srv\/stone-house-(private|chat)/g },
  {
    name: 'non_example_email',
    re: /[A-Za-z0-9._%+-]+@(?!demo\.|example\.|course-mirror\.example|cloud\.example|techweekly\.example|stonehouse\.example)[A-Za-z0-9.-]+\.(?:com|cn|edu\.cn|net|org|io)\b/gi,
  },
  { name: 'cn_mobile_phone', re: /(?<!\d)1[3-9]\d{9}(?!\d)/g },
  { name: 'real_cookie_secret', re: /sh_session=[A-Za-z0-9._-]{16,}/g },
];

function probeMedia(filePath) {
  const raw = execFileSync(
    'ffprobe',
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { encoding: 'utf8' },
  );
  const info = JSON.parse(raw);
  const v = info.streams.find((s) => s.codec_type === 'video');
  const [num, den] = String(v?.r_frame_rate || '0/1').split('/').map(Number);
  const fps = den ? Number((num / den).toFixed(1)) : 0;
  const sizeBytes = statSync(filePath).size;
  return {
    file: basename(filePath),
    codec: v?.codec_name ?? 'unknown',
    pixFmt: v?.pix_fmt ?? 'unknown',
    width: v?.width ?? 0,
    height: v?.height ?? 0,
    fps,
    durationSec: Number(Number(info.format?.duration || 0).toFixed(2)),
    sizeMB: Number((sizeBytes / (1024 * 1024)).toFixed(2)),
    sizeBytes,
  };
}

function checkMp4Faststart(filePath) {
  // Checks whether the 'moov' atom appears before 'mdat' in the first 256 KB.
  const fd = openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(Math.min(statSync(filePath).size, 262_144));
    readSync(fd, buf, 0, buf.length, 0);
    const moovIdx = buf.indexOf(Buffer.from('moov'));
    const mdatIdx = buf.indexOf(Buffer.from('mdat'));
    return moovIdx !== -1 && (mdatIdx === -1 || moovIdx < mdatIdx);
  } finally {
    closeSync(fd);
  }
}

function scanText(sourceName, text) {
  const hits = [];
  for (const p of FORBIDDEN_PATTERNS) {
    const matches = text.match(p.re);
    if (matches?.length) {
      hits.push({ source: sourceName, pattern: p.name, count: matches.length, sample: matches[0].slice(0, 12) + '…' });
    }
  }
  return hits;
}

function scanShowcaseDb(dbPath) {
  if (!existsSync(dbPath)) return { scanned: false, rows: 0, hits: [] };
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const hits = [];
  let rows = 0;
  try {
    const tables = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_index_%'`)
      .all()
      .map((t) => t.name);
    for (const table of tables) {
      const tableRows = db.prepare(`SELECT * FROM "${table}"`).all();
      rows += tableRows.length;
      const serialized = JSON.stringify(tableRows);
      hits.push(...scanText(`sqlite:${table}`, serialized));
    }
  } finally {
    db.close();
  }
  return { scanned: true, rows, hits };
}

function main() {
  const manifestPath = join(demoDir, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error(`Missing manifest.json at ${manifestPath}`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

  const assetChecks = [];
  const traceChecks = [];
  const piiHits = [];
  let allPassed = true;

  for (const clip of manifest.clips) {
    const gifInfo = probeMedia(clip.gifPath);
    const mp4Info = probeMedia(clip.mp4Path);
    const faststart = checkMp4Faststart(clip.mp4Path);
    const gifOk = gifInfo.sizeMB <= 5.0 && gifInfo.fps >= 15 && gifInfo.width >= 820;
    const mp4Ok = mp4Info.pixFmt === 'yuv420p' && faststart && mp4Info.width === 1280 && mp4Info.height === 720;
    if (!gifOk || !mp4Ok) allPassed = false;

    assetChecks.push({
      id: clip.id,
      name: clip.clipName,
      rawDurationSec: clip.rawDurationSec,
      outputDurationSec: clip.outputDurationSec,
      gif: { ...gifInfo, pass: gifOk },
      mp4: { ...mp4Info, faststart, pass: mp4Ok },
    });

    const tracePath = join(demoDir, `${clip.clipName}.trace.json`);
    const traceRaw = readFileSync(tracePath, 'utf8');
    piiHits.push(...scanText(basename(tracePath), traceRaw));
    const traceObj = JSON.parse(traceRaw);
    const isWorkbenchTour = traceObj.kind === 'workbench-tour';
    const charges = traceObj.trace?.charges ?? [];
    const totalTokens = charges.reduce((acc, c) => acc + (c.input_tokens || 0) + (c.output_tokens || 0), 0);
    const totalCny = charges.reduce((acc, c) => acc + (c.charged_microcents || 0), 0) / 100_000_000;
    const assistantTurns = (traceObj.trace?.turns ?? []).filter((t) => t.role === 'assistant');
    const domainSnaps = traceObj.domainSnapshots ? Object.values(traceObj.domainSnapshots) : [];
    const traceOk = isWorkbenchTour
      ? domainSnaps.length >= 4 && domainSnaps.every((s) => s.status === 200)
      : totalTokens > 0 && assistantTurns.length > 0;
    if (!traceOk) allPassed = false;

    traceChecks.push({
      id: clip.id,
      name: clip.clipName,
      kind: isWorkbenchTour ? 'workbench-tour' : 'agent-run',
      llmCalls: charges.length,
      totalTokens,
      costCny: Number(totalCny.toFixed(4)),
      assistantTurns: assistantTurns.length,
      audits: (traceObj.trace?.audits ?? []).length,
      memories: (traceObj.trace?.memories ?? []).length,
      domainEndpointsOk: domainSnaps.filter((s) => s.status === 200).length,
      pass: traceOk,
    });

    const domFile = join(workDir, `${clip.id}_dom.txt`);
    if (existsSync(domFile)) {
      piiHits.push(...scanText(`dom:${clip.id}`, readFileSync(domFile, 'utf8')));
    }
  }

  let heroCheck = null;
  if (manifest.hero?.path && existsSync(manifest.hero.path)) {
    const info = probeMedia(manifest.hero.path);
    const faststart = checkMp4Faststart(manifest.hero.path);
    const pass = info.pixFmt === 'yuv420p' && faststart && info.width === 1280 && info.height === 720;
    if (!pass) allPassed = false;
    heroCheck = { ...info, faststart, pass };
  }

  const dbScan = scanShowcaseDb(join(workDir, 'showcase-final.db'));
  piiHits.push(...dbScan.hits);
  if (piiHits.length > 0) allPassed = false;

  // Write AUDIT_REPORT.md
  const reportLines = [
    '# Stone House Demo Assets · 自动化质量、溯源与零隐私审计报告',
    '',
    `- **生成时间**：\`${new Date().toISOString()}\``,
    `- **录制环境**：生产同构隔离沙箱（编译后 \`backend/dist\` + \`frontend/dist\` + 独立合成 SQLite + 真实 \`${manifest.aiModel}\`）`,
    `- **画幅标准**：\`${manifest.viewport}\``,
    `- **总体结论**：${allPassed ? '✅ **全部门禁通过（零隐私泄漏 · 全部素材达标 · 全链路真实执行可溯源）**' : '❌ 存在未通过项，请检查明细'}`,
    '',
    '## 1. 视频与 GIF 硬指标校验（`ffprobe`）',
    '',
    '| 编号 | 素材名 | 原耗时 → 成片耗时 | GIF（`gifski`） | MP4（H.264 `yuv420p` + `faststart`） | 状态 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...assetChecks.map(
      (a) =>
        `| ${a.id} | \`${a.name}\` | ${a.rawDurationSec}s → ${a.outputDurationSec}s | ${a.gif.width}×${a.gif.height} @ ${a.gif.fps}fps · **${a.gif.sizeMB} MB** | ${a.mp4.width}×${a.mp4.height} @ ${a.mp4.fps}fps · **${a.mp4.sizeMB} MB** · faststart=${a.mp4.faststart} | ${a.gif.pass && a.mp4.pass ? '✅ PASS' : '❌ FAIL'} |`,
    ),
    ...(heroCheck
      ? [
          `| Hero | \`${heroCheck.file}\` | 总长 ${heroCheck.durationSec}s | — | ${heroCheck.width}×${heroCheck.height} @ ${heroCheck.fps}fps · **${heroCheck.sizeMB} MB** · faststart=${heroCheck.faststart} | ${heroCheck.pass ? '✅ PASS' : '❌ FAIL'} |`,
        ]
      : []),
    '',
    '## 2. 真实模型与工具执行可溯源校验（反摆拍证据）',
    '',
    '| 编号 | 伴随 Trace 文件 | 真实 LLM 调用次数 | 总 Token | 真实成本 (CNY) | 助手轮次 | L1/L2 审计行 | 记忆文件数 | 状态 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...traceChecks.map((t) =>
      t.kind === 'workbench-tour'
        ? `| ${t.id} | \`${t.name}.trace.json\` | 实机 API 巡检（${t.domainEndpointsOk} 域 200 OK） | — | ¥0.0000 | — | — | — | ${t.pass ? '✅ PASS' : '❌ FAIL'} |`
        : `| ${t.id} | \`${t.name}.trace.json\` | ${t.llmCalls} | ${t.totalTokens.toLocaleString()} | ¥${t.costCny.toFixed(4)} | ${t.assistantTurns} | ${t.audits} | ${t.memories} | ${t.pass ? '✅ PASS' : '❌ FAIL'} |`,
    ),
    '',
    '## 3. 零隐私与零凭据泄漏扫描',
    '',
    `- **扫描范围**：Showcase SQLite 全表（${dbScan.rows} 行）+ 4 份 \`*.trace.json\` + 4 份录制态完整浏览器 DOM 快照`,
    `- **扫描规则**：生产域名（\`stonehousedesk.cn\`）、真实 API Key（\`sk-...\`）、Bearer Token、私有加密卷路径（\`/srv/stone-house-*\`）、非合成域名邮箱、中国大陆 11 位手机号、真实会话 Cookie`,
    `- **命中次数**：**${piiHits.length}**`,
    ...(piiHits.length ? ['', '```json', JSON.stringify(piiHits, null, 2), '```'] : []),
    '',
  ];
  writeFileSync(join(demoDir, 'AUDIT_REPORT.md'), reportLines.join('\n'));

  // Write README_EMBED.md (copy-paste ready for GitHub README & /projects portfolio)
  const embedLines = [
    '# Stone House · HouseBot Agent 视觉展示嵌入代码（GitHub README / 作品集即粘即用）',
    '',
    '> 所有演示均运行在 **Stone House 正式版编译产物（`backend/dist` + `frontend/dist`）+ 隔离合成库 + 真实 DeepSeek V4.1 Flash** 上，每段附带可核验的原始工具调用与 Token 计费轨迹（`*.trace.json`）。',
    '',
    '---',
    '',
    '## 方案 A：GitHub README 嵌入片段（GIF 静音自动播放，单图均 < 5 MB）',
    '',
    '```markdown',
    '## HouseBot · Agent Harness 与安全治理实机演示',
    '',
    '![Stone House · Personal Agent](docs/assets/demo/00-stonehouse-hero-poster.png)',
    '',
    '### 1. 跨 7 域查证与实时步骤勾选',
    '单条永续对话流先通过 `update_plan` 拆解步骤并实时勾选，经 SQLite/FTS5 跨课表、畅课、邮箱与账本核对事实，输出带可点击编号出处的行动清单（[查看真实执行 Trace](docs/assets/demo/01-plan-and-multidomain-stream.trace.json)）。',
    '',
    '![跨 7 域查证与实时步骤勾选](docs/assets/demo/01-plan-and-multidomain-stream.gif)',
    '',
    '### 2. L0–L3 分级权限与污点追踪防御（Prompt Injection Defense）',
    '同一对话流对比三层边界：主人亲口 L1 记账/提醒零摩擦直落并写入可撤销审计；读取含提示词注入的第三方邮件后自动识别并拒绝越权删除与记忆污染；L3 外部发送由后端代码级硬阻断，零绕过入口（[查看真实执行 Trace](docs/assets/demo/02-l0-l3-taint-governance.trace.json)）。',
    '',
    '![L0-L3 分级权限与污点防御](docs/assets/demo/02-l0-l3-taint-governance.gif)',
    '',
    '### 3. 分层长期记忆 `/memories`、QuickJS Wasm 技能与只读 Routine',
    '展示主加密卷 SQLite 内的 Tier-1/Tier-2 虚拟记忆文件树（含来源血缘与永久遗忘黑名单）、离线 QuickJS Wasm 确定性技能沉淀（`quickjs-wasm`）、L0–L3 权限与月度费用上限，以及一句话建立只读例行任务（[查看真实执行 Trace](docs/assets/demo/03-memory-and-wasm-skills.trace.json)）。',
    '',
    '![分层长期记忆与 Wasm 技能](docs/assets/demo/03-memory-and-wasm-skills.gif)',
    '',
    '### 4. 13:50 临近改期 SSE 实时重排 × 非模态 `⌘J` 停靠助手',
    '畅课外部截止从 `23:59` 临时改至 `13:50` 时，经真实同步与 `/v1/stream` SSE 实时重排至 `14:00 计算机网络 · N203` 之前；右侧非模态 `⌘J` 停靠助手即时读取最新源事实给出 10 分钟应急方案（[查看真实执行 Trace](docs/assets/demo/04-live-sse-reschedule-and-docked-agent.trace.json)）。',
    '',
    '![13:50 临近改期 SSE 实时重排](docs/assets/demo/04-live-sse-reschedule-and-docked-agent.gif)',
    '',
    '### 5. 七大业务域工作台全览（日程课表 · 收藏星图 · 0 分误差账本 · 订阅日历 · 消息与 Homelab）',
    '完整呈现 HouseBot 所依托的同源工作台底座：周/日课表与日程表、带知识星图的收藏库、整数分 0 误差账本与财务可视化、12 色订阅续费日历、多渠道统一消息与 Homelab 设备链路观测（[查看实机域快照 Trace](docs/assets/demo/05-workbench-7-domains-tour.trace.json)）。',
    '',
    '![七大业务域工作台全览](docs/assets/demo/05-workbench-7-domains-tour.gif)',
    '```',
    '',
    '---',
    '',
    '## 方案 B：`/projects` 作品集页 / 高清 MP4 嵌入片段（1280×720 @ 30fps，体积比 GIF 小一半）',
    '',
    '```html',
    '<!-- 完整主线 Hero Demo（含 V1-C 封面与四章节连贯版） -->',
    '<video controls muted playsinline preload="metadata" poster="/docs/assets/demo/00-stonehouse-hero-poster.png" style="width:100%;border-radius:12px;border:1px solid #e7e5e4;">',
    '  <source src="/docs/assets/demo/00-stonehouse-hero-demo.mp4" type="video/mp4" />',
    '</video>',
    '```',
    '',
    '> 提示：在 GitHub 仓库的 Issue / PR 编辑器中也可以直接把 `docs/assets/demo/00-stonehouse-hero-demo.mp4` 拖入上传，复制生成的 GitHub CDN 视频链接粘贴进 `README.md`，即可在 README 顶部获得 1080p 级别的原生 `<video>` 播放器。',
    '',
  ];
  writeFileSync(join(demoDir, 'README_EMBED.md'), embedLines.join('\n'));

  console.log(JSON.stringify({ allPassed, piiHitsCount: piiHits.length, assetChecks, traceChecks, heroCheck }, null, 2));
  if (!allPassed) process.exit(1);
}

main();
