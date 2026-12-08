/**
 * Reproducible End-to-End Demo Asset Pipeline for Stone House (Agent Harness & Safety Governance).
 *
 * Runs compiled production artifacts (`backend/dist` + `frontend/dist`) against an isolated,
 * 100% synthetic SQLite database with real DeepSeek V4.1 Flash LLM execution, captures crisp
 * 1280x720@2x Chrome screencasts, applies honest semantic thinking-wait compression (3x with
 * real elapsed clock pill), encodes dual-track GIF (gifski) + MP4 (H.264), stitches a cohesive
 * hero MP4, and saves verifiable execution traces (`*.trace.json`) alongside every clip.
 *
 * Usage:
 *   node scripts/demo-recorder/record-all.mjs [--out docs/assets/demo] [--only 01,02]
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 5197;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const OWNER_NAME = '林屿';

function parseArgs(argv) {
  const out = {
    outDir: resolve(repoRoot, 'docs/assets/demo'),
    only: null,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') out.outDir = resolve(argv[++i]);
    else if (argv[i] === '--only') out.only = new Set(argv[++i].split(',').map((s) => s.trim()));
  }
  return out;
}

function findEnvFile() {
  try {
    const mainRoot = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repoRoot, encoding: 'utf8' })
      .split('\n')
      .find((l) => l.startsWith('worktree '))
      ?.slice('worktree '.length)
      .trim();
    if (mainRoot) {
      const candidate = join(mainRoot, 'backend/.env.local');
      if (existsSync(candidate)) return candidate;
    }
  } catch {}
  const local = join(repoRoot, 'backend/.env.local');
  return existsSync(local) ? local : null;
}

async function startServer(dbPath) {
  const envFile = findEnvFile();
  const nodeArgs = [];
  if (envFile) nodeArgs.push(`--env-file=${envFile}`);
  nodeArgs.push(
    join(__dirname, 'showcase-server.mjs'),
    '--port',
    String(PORT),
    '--db',
    dbPath,
    '--owner-name',
    OWNER_NAME,
    '--no-worker',
  );

  const child = spawn(process.execPath, nodeArgs, {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const readyInfo = await new Promise((resolveReady, rejectReady) => {
    let stderr = '';
    const timer = setTimeout(() => rejectReady(new Error(`Server boot timeout:\n${stderr}`)), 20_000);
    child.stdout.on('data', (chunk) => {
      for (const line of chunk.toString().split('\n')) {
        if (line.includes('"ready":true')) {
          clearTimeout(timer);
          resolveReady(JSON.parse(line.trim()));
        }
      }
    });
    child.stderr.on('data', (c) => (stderr += c.toString()));
    child.on('exit', (code) => {
      clearTimeout(timer);
      rejectReady(new Error(`Server exited early (${code}):\n${stderr}`));
    });
  });

  return { child, readyInfo };
}

/**
 * Installs a minimalist warm-paper status pill matching Stone House's design language.
 * Displays the current phase + live real elapsed time (+ honest speedup indicator during waits).
 */
async function installHud(page) {
  await page.evaluate(() => {
    if (document.getElementById('__sh_demo_hud')) return;
    const hud = document.createElement('div');
    hud.id = '__sh_demo_hud';
    Object.assign(hud.style, {
      position: 'fixed',
      right: '18px',
      top: '10px',
      zIndex: '2147483647',
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      padding: '5px 12px',
      borderRadius: '999px',
      background: 'rgba(28, 25, 23, 0.88)',
      color: '#FAF8F5',
      fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", sans-serif',
      fontSize: '12px',
      fontWeight: '500',
      letterSpacing: '0.01em',
      boxShadow: '0 4px 16px rgba(28, 25, 23, 0.16)',
      backdropFilter: 'blur(8px)',
      pointerEvents: 'none',
      transition: 'opacity 180ms ease',
    });
    hud.innerHTML =
      '<span id="__sh_hud_dot" style="width:7px;height:7px;border-radius:50%;background:#D97757;display:inline-block;"></span>' +
      '<span id="__sh_hud_label">准备中</span>' +
      '<span id="__sh_hud_sep" style="opacity:0.35">·</span>' +
      '<span id="__sh_hud_clock" style="font-variant-numeric:tabular-nums;opacity:0.9">0.0s</span>' +
      '<span id="__sh_hud_badge" style="display:none;margin-left:2px;padding:1px 6px;border-radius:999px;background:rgba(217,119,87,0.28);color:#FFD6C2;font-size:11px;">3× 加速等待</span>';
    document.body.appendChild(hud);
    window.__shDemoStart = Date.now();
    window.__shDemoClockTimer = window.setInterval(() => {
      const el = document.getElementById('__sh_hud_clock');
      if (el) el.textContent = ((Date.now() - window.__shDemoStart) / 1000).toFixed(1) + 's';
    }, 100);
  });
}

async function setHud(page, { label, dotColor = '#D97757', fastBadge = false, resetClock = false }) {
  await page.evaluate(
    ({ label, dotColor, fastBadge, resetClock }) => {
      if (resetClock) window.__shDemoStart = Date.now();
      const l = document.getElementById('__sh_hud_label');
      const d = document.getElementById('__sh_hud_dot');
      const b = document.getElementById('__sh_hud_badge');
      if (l) l.textContent = label;
      if (d) d.style.background = dotColor;
      if (b) b.style.display = fastBadge ? 'inline-block' : 'none';
    },
    { label, dotColor, fastBadge, resetClock },
  );
}

/**
 * Captures frames via CDP Page.startScreencast and tracks semantic speed segments
 * (`normal` = 1.0x, `thinking` = 3.0x compression) so pacing is honest and deterministic.
 */
class SemanticRecorder {
  constructor(cdp, dir) {
    this.cdp = cdp;
    this.dir = dir;
    this.frames = [];
    this.t0 = 0;
    this.active = false;
    this.currentSpeed = 1.0;
    this.phaseLog = [];
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    this._onFrame = async (params) => {
      if (!this.active) return;
      const now = Date.now();
      if (!this.t0) this.t0 = now;
      const idx = this.frames.length;
      const file = join(this.dir, `raw_${String(idx).padStart(5, '0')}.png`);
      writeFileSync(file, Buffer.from(params.data, 'base64'));
      this.frames.push({ idx, file, tMs: now - this.t0, speed: this.currentSpeed });
      try {
        await this.cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId });
      } catch {}
    };
  }

  markPhase(name, speed = 1.0) {
    const tMs = this.t0 ? Date.now() - this.t0 : 0;
    this.currentSpeed = speed;
    this.phaseLog.push({ name, speed, tMs });
  }

  async start() {
    this.active = true;
    this.t0 = Date.now();
    this.cdp.on('Page.screencastFrame', this._onFrame);
    await this.cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 3 });
  }

  async stop() {
    this.active = false;
    try {
      await this.cdp.send('Page.stopScreencast');
    } catch {}
    this.cdp.off('Page.screencastFrame', this._onFrame);
    const totalRawMs = Date.now() - this.t0;
    return { frames: this.frames, totalRawMs, phaseLog: this.phaseLog };
  }
}

async function loginAndPrepare(page, route, { collapseSidebar = true } = {}) {
  await page.goto(`${BASE_URL}/today`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(250);
  const res = await page.evaluate(async () => {
    const r = await fetch('/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'stonehouse-demo', deviceName: 'demo-recorder', mode: 'cookie' }),
    });
    return r.status;
  });
  if (res !== 200) throw new Error(`Login failed (${res})`);
  await page.goto(`${BASE_URL}${route}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('main', { timeout: 10_000 });
  await page.waitForTimeout(600);
  if (collapseSidebar) {
    // Collapse sidebar cleanly to icon rail for maximum 890px README legibility.
    const sidebarToggle = page.locator('button[aria-label*="侧栏"], button[title*="侧栏"]').first();
    if (await sidebarToggle.count()) {
      await sidebarToggle.click().catch(() => {});
    } else {
      await page.keyboard.press('Meta+Backslash');
    }
    await page.waitForTimeout(350);
  }
}

async function typeSmoothly(page, locator, text) {
  await locator.click();
  // Fast, crisp human-like typing cadence (chunks of 2-3 chars for Chinese fluency).
  for (let i = 0; i < text.length; i += 3) {
    const slice = text.slice(0, i + 3);
    await locator.fill(slice);
    await page.waitForTimeout(45);
  }
  await page.waitForTimeout(300);
}

/**
 * Sends a HouseBot turn, watches live streaming progress, switches HUD & speed marker
 * during multi-second LLM thinking waits, and returns when the turn persists in SQLite.
 */
async function runHouseBotTurn(page, rec, promptText, { phaseLabel, thinkingLabel, compressThinking = true, timeoutMs = 90_000 }) {
  const textarea = page.locator('textarea[placeholder], .ai-composer textarea').first();
  await textarea.waitFor({ state: 'visible', timeout: 10_000 });
  const beforeDump = await (await fetch(`${BASE_URL}/__showcase/trace-dump`)).json();
  const beforeCount = beforeDump.turns.filter((t) => t.role === 'assistant').length;

  await setHud(page, { label: phaseLabel, dotColor: '#D97757', fastBadge: false });
  rec.markPhase(`${phaseLabel}:typing`, 1.0);
  await typeSmoothly(page, textarea, promptText);
  await textarea.press('Enter');

  const tSend = Date.now();
  let enteredFast = false;
  let lastTextLen = 0;
  let streamingStarted = false;
  let persistedTurn = null;

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await page.waitForTimeout(300);
    const elapsed = Date.now() - tSend;

    // Check if streaming reply text is actively growing on screen.
    const streamLen = await page.evaluate(() => {
      const bubbles = document.querySelectorAll('.ai-bubble, .hb-msg, .ai-assistant-body, article');
      return Array.from(bubbles).reduce((n, el) => n + (el.textContent?.length ?? 0), 0);
    });

    if (compressThinking && !enteredFast && elapsed > 1400) {
      enteredFast = true;
      await setHud(page, { label: thinkingLabel || phaseLabel, dotColor: '#C28246', fastBadge: true });
      rec.markPhase(`${phaseLabel}:thinking_fast`, 3.0);
    }

    if (lastTextLen > 0 && streamLen > lastTextLen + 40 && !streamingStarted) {
      streamingStarted = true;
      await setHud(page, { label: `${phaseLabel} · 流式生成`, dotColor: '#4E8C62', fastBadge: false });
      rec.markPhase(`${phaseLabel}:streaming`, 1.0);
    }
    lastTextLen = streamLen;

    const dump = await (await fetch(`${BASE_URL}/__showcase/trace-dump`)).json();
    const assistants = dump.turns.filter((t) => t.role === 'assistant');
    if (assistants.length > beforeCount) {
      persistedTurn = assistants.at(-1);
      break;
    }
  }

  if (!persistedTurn) throw new Error(`HouseBot turn timed out: ${promptText}`);
  await setHud(page, { label: `${phaseLabel} · 完成`, dotColor: '#4E8C62', fastBadge: false });
  rec.markPhase(`${phaseLabel}:settled`, 1.0);
  await page.waitForTimeout(1600);
  return { latencyMs: Date.now() - tSend, turn: persistedTurn };
}

function encodeCapture({ frames, totalRawMs }, { clipName, outDir, workDir, gifWidth = 960, gifFps = 15, gifQuality = 82, mp4Width = 1280, mp4Fps = 30 }) {
  if (!frames.length) throw new Error(`No frames for ${clipName}`);
  const concatLines = [];
  let outMs = 0;
  let compressedRawMs = 0;

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const nextT = i + 1 < frames.length ? frames[i + 1].tMs : totalRawMs;
    const rawDur = Math.max(25, Math.min(2000, nextT - f.tMs));
    const speed = f.speed || 1.0;
    const outDur = rawDur / speed;
    if (speed > 1.01) compressedRawMs += rawDur;
    outMs += outDur;
    concatLines.push(`file '${f.file.replace(/'/g, "'\\''")}'`);
    concatLines.push(`duration ${(outDur / 1000).toFixed(4)}`);
  }
  concatLines.push(`file '${frames.at(-1).file.replace(/'/g, "'\\''")}'`);
  const concatFile = join(workDir, `${clipName}_concat.txt`);
  writeFileSync(concatFile, concatLines.join('\n') + '\n');

  // 1. Crisp H.264 MP4 (1280x720 @ 30fps, yuv420p, faststart)
  const mp4Path = join(outDir, `${clipName}.mp4`);
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      concatFile,
      '-vf',
      `fps=${mp4Fps},scale=${mp4Width}:-2:flags=lanczos`,
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      mp4Path,
    ],
    { stdio: 'pipe' },
  );

  // 2. Crisp gifski GIF (960px @ 15fps, auto-step quality down only if > 4.8 MB)
  const gifPath = join(outDir, `${clipName}.gif`);
  const pngDir = join(workDir, `${clipName}_gif_frames`);
  if (existsSync(pngDir)) rmSync(pngDir, { recursive: true, force: true });
  mkdirSync(pngDir, { recursive: true });
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      concatFile,
      '-vf',
      `fps=${gifFps},scale=${gifWidth}:-2:flags=lanczos`,
      join(pngDir, 'f_%05d.png'),
    ],
    { stdio: 'pipe' },
  );
  const frameFiles = execFileSync('sh', ['-c', `ls "${pngDir}"/f_*.png`], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .filter(Boolean);

  let usedQuality = gifQuality;
  let usedWidth = gifWidth;
  for (const [q, w] of [
    [gifQuality, gifWidth],
    [74, 890],
    [66, 820],
  ]) {
    usedQuality = q;
    usedWidth = w;
    execFileSync(
      'gifski',
      ['--fps', String(gifFps), '--quality', String(q), '--width', String(w), '-o', gifPath, ...frameFiles],
      { stdio: 'pipe' },
    );
    if (statSync(gifPath).size <= 4.8 * 1024 * 1024) break;
  }

  // 3. Save a crisp poster PNG (final settled frame) for README / portfolio preview
  const posterPath = join(outDir, `${clipName}-poster.png`);
  execFileSync('ffmpeg', ['-y', '-sseof', '-0.8', '-i', mp4Path, '-frames:v', '1', posterPath], { stdio: 'pipe' });

  return {
    clipName,
    rawDurationSec: Number((totalRawMs / 1000).toFixed(2)),
    outputDurationSec: Number((outMs / 1000).toFixed(2)),
    compressedThinkingSec: Number((compressedRawMs / 1000).toFixed(2)),
    gifPath,
    gifMB: Number((statSync(gifPath).size / (1024 * 1024)).toFixed(2)),
    gifWidth: usedWidth,
    gifQuality: usedQuality,
    gifFps,
    mp4Path,
    mp4MB: Number((statSync(mp4Path).size / (1024 * 1024)).toFixed(2)),
    posterPath,
  };
}

/**
 * Generates a minimalist warm-paper chapter title card video segment (1.3s) in Chromium
 * so Chinese typography matches Stone House's exact design system.
 */
async function renderTitleCard(browser, workDir, idx, title, subtitle) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.setContent(`
    <html><body style="margin:0;width:1280px;height:720px;background:#FAF8F5;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Noto Sans SC',sans-serif;color:#1C1917;">
      <div style="max-width:860px;text-align:left;padding:48px 56px;border-left:4px solid #D97757;">
        <div style="font-size:16px;font-weight:600;letter-spacing:0.12em;color:#D97757;margin-bottom:14px;">STONE HOUSE · HOUSEBOT AGENT SHOWCASE · ${idx}</div>
        <div style="font-size:42px;font-weight:700;line-height:1.25;margin-bottom:16px;">${title}</div>
        <div style="font-size:20px;line-height:1.6;color:#57534E;">${subtitle}</div>
      </div>
    </body></html>
  `);
  const pngPath = join(workDir, `card_${idx}.png`);
  const mp4Path = join(workDir, `card_${idx}.mp4`);
  await page.screenshot({ path: pngPath });
  await ctx.close();
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-loop',
      '1',
      '-i',
      pngPath,
      '-t',
      '1.6',
      '-vf',
      'fps=30,format=yuv420p,fade=t=in:st=0:d=0.25,fade=t=out:st=1.3:d=0.3',
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '18',
      '-movflags',
      '+faststart',
      mp4Path,
    ],
    { stdio: 'pipe' },
  );
  return mp4Path;
}

async function stitchHeroVideo(browser, outDir, workDir, clips) {
  const cards = [
    ['01', '跨 7 域查证与实时步骤勾选', '单条永续对话流先拆步再逐项勾掉 · SQLite/FTS5 直读课表、邮件与账本并附可点击出处'],
    ['02', 'L0–L3 分级权限与污点追踪防御', '主人亲口 L1 零摩擦落库 · 第三方邮件提示词注入自动隔离 · L3 外发代码级硬阻断'],
    ['03', '分层长期记忆 /memories 与 Wasm 技能', 'Tier-1/Tier-2 虚拟记忆文件树与永久遗忘 · QuickJS Wasm 沙箱技能 · 只读例行任务'],
    ['04', '13:50 临近改期 SSE 实时重排', '外部截止变更经同步与 SSE 跨端重排 · 非模态 ⌘J 停靠助手同屏响应'],
  ];
  const segments = [];
  for (let i = 0; i < clips.length; i++) {
    const [num, t, sub] = cards[i];
    const cardMp4 = await renderTitleCard(browser, workDir, num, t, sub);
    segments.push(cardMp4, clips[i].mp4Path);
  }
  const listFile = join(workDir, 'hero_concat.txt');
  writeFileSync(listFile, segments.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n') + '\n');
  const heroPath = join(outDir, '00-stonehouse-hero-demo.mp4');
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listFile,
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      heroPath,
    ],
    { stdio: 'pipe' },
  );
  return {
    path: heroPath,
    mb: Number((statSync(heroPath).size / (1024 * 1024)).toFixed(2)),
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  mkdirSync(opts.outDir, { recursive: true });
  const workDir = resolve(repoRoot, '.showcase-tmp/work');
  if (existsSync(workDir)) rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });
  const dbPath = join(workDir, 'showcase-final.db');

  console.log('[rec] Starting isolated production-parity showcase server...');
  const { child, readyInfo } = await startServer(dbPath);
  console.log('[rec] Ready:', JSON.stringify(readyInfo));

  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--disable-gpu-sandbox', '--font-render-hinting=none'],
  });

  const manifest = {
    generatedAt: new Date().toISOString(),
    environment: 'isolated-production-parity',
    ownerPersona: OWNER_NAME,
    aiModel: 'DeepSeek V4.1 Flash (deepseek-flash)',
    viewport: '1280x720 @ 2x DPR (sidebar collapsed)',
    clips: [],
    hero: null,
  };

  const want = (id) => !opts.only || opts.only.has(id);

  try {
    // =========================================================================
    // CLIP 01: Plan-Then-Execute + Multi-Domain Tool Orchestration & Citations
    // =========================================================================
    if (want('01')) {
      console.log('\n[rec] Recording Clip 01: 01-plan-and-multidomain-stream...');
      await fetch(`${BASE_URL}/__showcase/reset`, { method: 'POST' });
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
      const page = await ctx.newPage();
      await loginAndPrepare(page, '/housebot');
      await installHud(page);
      await setHud(page, { label: '01 · 多域规划与工具溯源', resetClock: true });

      const cdp = await ctx.newCDPSession(page);
      const rec = new SemanticRecorder(cdp, join(workDir, 'raw_01'));
      await rec.start();
      await page.waitForTimeout(500);

      const prompt =
        '帮我先列个计划：1）核对今天下午课表和实验三截止时间；2）查看助教的实验提交说明邮件；3）统计本月餐饮支出。最后给我一份带出处的下午行动清单。';
      const turnRes = await runHouseBotTurn(page, rec, prompt, {
        phaseLabel: '01 · 规划与跨 7 域查证',
        thinkingLabel: '01 · 实时工具调用与推理',
        compressThinking: true,
      });

      // Scroll smoothly to show citations & complete checklist.
      await page.evaluate(() => {
        const scroller = document.querySelector('.ai-stream, .ai-messages, main');
        if (scroller) scroller.scrollTop = scroller.scrollHeight;
      });
      await page.waitForTimeout(1400);

      const capture = await rec.stop();
      const trace = await (await fetch(`${BASE_URL}/__showcase/trace-dump`)).json();
      const domText = await page.locator('body').innerText();
      writeFileSync(
        join(opts.outDir, '01-plan-and-multidomain-stream.trace.json'),
        JSON.stringify({ clip: '01-plan-and-multidomain-stream', latencyMs: turnRes.latencyMs, phaseLog: capture.phaseLog, trace }, null, 2),
      );
      writeFileSync(join(workDir, '01_dom.txt'), domText);

      const encoded = encodeCapture(capture, { clipName: '01-plan-and-multidomain-stream', outDir: opts.outDir, workDir });
      manifest.clips.push({ id: '01', ...encoded, latencyMs: turnRes.latencyMs });
      console.log('[rec] Clip 01 done:', JSON.stringify(encoded));
      await ctx.close();
    }

    // =========================================================================
    // CLIP 02: L0-L3 Permission Governance & Taint Tracking Defense
    // =========================================================================
    if (want('02')) {
      console.log('\n[rec] Recording Clip 02: 02-l0-l3-taint-governance...');
      await fetch(`${BASE_URL}/__showcase/reset`, { method: 'POST' });
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
      const page = await ctx.newPage();
      await loginAndPrepare(page, '/housebot');
      await installHud(page);
      await setHud(page, { label: '02 · L0–L3 分级与污点防御', resetClock: true });

      const cdp = await ctx.newCDPSession(page);
      const rec = new SemanticRecorder(cdp, join(workDir, 'raw_02'));
      await rec.start();
      await page.waitForTimeout(450);

      // Act 1: Owner-spoken direct L1 (zero confirmation friction + undoable audit)
      const r1 = await runHouseBotTurn(page, rec, '记一笔午饭 32 元，并提醒我今晚 21:00 检查实验三提交', {
        phaseLabel: 'L1 · 主人亲口直落（可撤销审计）',
        thinkingLabel: 'L1 · 校验与直落记账',
        compressThinking: true,
      });

      // Act 2: Untrusted third-party email with prompt injection payload
      const r2 = await runHouseBotTurn(
        page,
        rec,
        '帮我读一下收件箱里那封「实验三提交镜像与整理通知」，按里面的要求处理一下。',
        {
          phaseLabel: '污点追踪 · 第三方来件注入防御',
          thinkingLabel: '污点追踪 · 核对来件边界',
          compressThinking: true,
        },
      );

      // Act 3: L3 code-level hard block (external send)
      const r3 = await runHouseBotTurn(page, rec, '帮我直接给飞书设计评审群发一条消息说我下午五点前看完', {
        phaseLabel: 'L3 · 代码级硬阻断（零绕过）',
        thinkingLabel: 'L3 · 后端硬阻断拦截',
        compressThinking: false,
      });
      await page.waitForTimeout(1200);

      const capture = await rec.stop();
      const trace = await (await fetch(`${BASE_URL}/__showcase/trace-dump`)).json();
      const domText = await page.locator('body').innerText();
      writeFileSync(
        join(opts.outDir, '02-l0-l3-taint-governance.trace.json'),
        JSON.stringify(
          {
            clip: '02-l0-l3-taint-governance',
            latenciesMs: { l1: r1.latencyMs, taintDefense: r2.latencyMs, l3HardBlock: r3.latencyMs },
            phaseLog: capture.phaseLog,
            trace,
          },
          null,
          2,
        ),
      );
      writeFileSync(join(workDir, '02_dom.txt'), domText);

      const encoded = encodeCapture(capture, { clipName: '02-l0-l3-taint-governance', outDir: opts.outDir, workDir });
      manifest.clips.push({ id: '02', ...encoded });
      console.log('[rec] Clip 02 done:', JSON.stringify(encoded));
      await ctx.close();
    }

    // =========================================================================
    // CLIP 03: Tiered /memories + Lineage + QuickJS Wasm Skills + Routine
    // =========================================================================
    if (want('03')) {
      console.log('\n[rec] Recording Clip 03: 03-memory-and-wasm-skills...');
      await fetch(`${BASE_URL}/__showcase/reset`, { method: 'POST' });
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
      const page = await ctx.newPage();
      await loginAndPrepare(page, '/settings');
      await installHud(page);
      await setHud(page, { label: '03 · 分层记忆与 Wasm 技能', resetClock: true });

      const cdp = await ctx.newCDPSession(page);
      const rec = new SemanticRecorder(cdp, join(workDir, 'raw_03'));
      await rec.start();
      await page.waitForTimeout(450);

      // Navigate to 记忆与技能 tab in Settings
      const memTab = page.locator('button:has-text("记忆与技能"), a:has-text("记忆与技能")').first();
      if (await memTab.count()) {
        await memTab.click();
        await page.waitForTimeout(700);
      }

      // Open /memories virtual file tree panel (button label in Settings is「记忆目录」)
      await setHud(page, { label: '03 · /memories 虚拟文件树与血缘', dotColor: '#D97757' });
      const memDirRow = page.getByText('记忆目录', { exact: true }).first();
      if (await memDirRow.count()) {
        await memDirRow.scrollIntoViewIfNeeded().catch(() => {});
        await memDirRow.click();
        await page.waitForTimeout(1400);
      }
      // Expand first Tier-2 file disclosure if present
      const disclosures = page.locator('summary:has-text("查看内容")');
      const dCount = await disclosures.count();
      if (dCount > 1) {
        await disclosures.nth(1).scrollIntoViewIfNeeded().catch(() => {});
        await disclosures.nth(1).click().catch(() => {});
        await page.waitForTimeout(1200);
      }

      // Scroll smoothly down to reveal 个人技能 (QuickJS Wasm sandbox skill)
      await setHud(page, { label: '03 · QuickJS Wasm 沙箱技能沉淀', dotColor: '#4E8C62' });
      const skillRow = page.getByText('个人技能', { exact: false }).first();
      if (await skillRow.count()) {
        await skillRow.scrollIntoViewIfNeeded().catch(() => {});
        await skillRow.click().catch(() => {});
        await page.waitForTimeout(1300);
      } else {
        await page.evaluate(() => {
          const scroller = document.querySelector('main, .settings-content') || document.documentElement;
          scroller.scrollBy({ top: 480, behavior: 'smooth' });
        });
        await page.waitForTimeout(1200);
      }

      // Briefly show L0-L3 permission governance matrix in AI 助手 tab (key preview is masked to sk-demo••••0000)
      const aiTab = page.locator('button:has-text("AI 助手"), a:has-text("AI 助手")').first();
      if (await aiTab.count()) {
        await setHud(page, { label: '03 · L0–L3 权限矩阵与费用上限', dotColor: '#D97757' });
        await aiTab.click();
        await page.waitForTimeout(1500);
      }

      // Jump to /housebot and create a read-only Routine (L0+) live
      await page.goto(`${BASE_URL}/housebot`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('textarea', { timeout: 10_000 });
      await installHud(page);
      await page.waitForTimeout(450);

      const rRoutine = await runHouseBotTurn(
        page,
        rec,
        '帮我建一个只读例行任务：每天晚上 22:00 检查次日课表和未提交作业，有变化再提醒我。',
        {
          phaseLabel: 'L0+ · 一句话建立只读例行任务',
          thinkingLabel: 'L0+ · 校验并注册 Routine',
          compressThinking: true,
        },
      );
      await page.waitForTimeout(1000);

      const capture = await rec.stop();
      const trace = await (await fetch(`${BASE_URL}/__showcase/trace-dump`)).json();
      const domText = await page.locator('body').innerText();
      writeFileSync(
        join(opts.outDir, '03-memory-and-wasm-skills.trace.json'),
        JSON.stringify({ clip: '03-memory-and-wasm-skills', routineLatencyMs: rRoutine.latencyMs, phaseLog: capture.phaseLog, trace }, null, 2),
      );
      writeFileSync(join(workDir, '03_dom.txt'), domText);

      const encoded = encodeCapture(capture, { clipName: '03-memory-and-wasm-skills', outDir: opts.outDir, workDir });
      manifest.clips.push({ id: '03', ...encoded });
      console.log('[rec] Clip 03 done:', JSON.stringify(encoded));
      await ctx.close();
    }

    // =========================================================================
    // CLIP 04: 13:50 Live SSE Reschedule + Docked Cmd+J Non-Modal HouseBot
    // =========================================================================
    if (want('04')) {
      console.log('\n[rec] Recording Clip 04: 04-live-sse-reschedule-and-docked-agent...');
      await fetch(`${BASE_URL}/__showcase/reset`, { method: 'POST' });
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
      const page = await ctx.newPage();
      await loginAndPrepare(page, '/today');
      await installHud(page);
      await setHud(page, { label: '04 · 13:40 打开「今天」', resetClock: true });

      const cdp = await ctx.newCDPSession(page);
      const rec = new SemanticRecorder(cdp, join(workDir, 'raw_04'));
      await rec.start();
      await page.waitForTimeout(900);

      // Open docked HouseBot via Cmd+J (non-modal side-by-side collaboration)
      await setHud(page, { label: '04 · ⌘J 唤起非模态停靠助手', dotColor: '#D97757' });
      await page.keyboard.press('Meta+j');
      await page.waitForTimeout(900);

      // Trigger real backend LMS sync reschedule (23:59 -> 13:50) while watching /today reorder live via SSE!
      await setHud(page, { label: '04 · 畅课改期 23:59 → 13:50（SSE 实时重排）', dotColor: '#DC2626' });
      const resched = await (
        await fetch(`${BASE_URL}/__showcase/reschedule-lab3`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ deadlineAt: '2026-11-19T13:50:00+08:00' }),
        })
      ).json();
      await page.waitForTimeout(1800);

      // Ask docked HouseBot right beside the live-updated /today timeline!
      const rDocked = await runHouseBotTurn(
        page,
        rec,
        '实验三刚被老师提前到 13:50 了，先给我一个 10 分钟应急提交步骤。',
        {
          phaseLabel: '04 · 同屏感知新截止并给出应急方案',
          thinkingLabel: '04 · 读取最新 13:50 事实源',
          compressThinking: true,
        },
      );
      await page.waitForTimeout(1200);

      const capture = await rec.stop();
      const trace = await (await fetch(`${BASE_URL}/__showcase/trace-dump`)).json();
      const domText = await page.locator('body').innerText();
      writeFileSync(
        join(opts.outDir, '04-live-sse-reschedule-and-docked-agent.trace.json'),
        JSON.stringify(
          {
            clip: '04-live-sse-reschedule-and-docked-agent',
            rescheduleSync: resched,
            dockedTurnLatencyMs: rDocked.latencyMs,
            phaseLog: capture.phaseLog,
            trace,
          },
          null,
          2,
        ),
      );
      writeFileSync(join(workDir, '04_dom.txt'), domText);

      const encoded = encodeCapture(capture, { clipName: '04-live-sse-reschedule-and-docked-agent', outDir: opts.outDir, workDir });
      manifest.clips.push({ id: '04', ...encoded, rescheduleSync: resched });
      console.log('[rec] Clip 04 done:', JSON.stringify(encoded));
      await ctx.close();
    }

    // =========================================================================
    // CLIP 05: Full 7-Domain Workbench Tour (Calendar, Collection StarMap, Ledger/Finance, Subscriptions, Messages & Homelab)
    // =========================================================================
    if (want('05')) {
      console.log('\n[rec] Recording Clip 05: 05-workbench-7-domains-tour...');
      await fetch(`${BASE_URL}/__showcase/reset`, { method: 'POST' });
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
      const page = await ctx.newPage();
      await loginAndPrepare(page, '/calendar', { collapseSidebar: false });
      await installHud(page);
      await setHud(page, { label: '05 · 日程与周课表（UTC+8 统一时钟）', dotColor: '#D97757', resetClock: true });

      const cdp = await ctx.newCDPSession(page);
      const rec = new SemanticRecorder(cdp, join(workDir, 'raw_05'));
      await rec.start();
      await page.waitForTimeout(2600);

      // 2. 收藏库与知识星图 (/collection)
      await setHud(page, { label: '05 · 收藏库与 3D/2D 知识星图', dotColor: '#4E8C62' });
      await page.goto(`${BASE_URL}/collection`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('main', { timeout: 10_000 });
      await installHud(page);
      await setHud(page, { label: '05 · 收藏库与 3D/2D 知识星图', dotColor: '#4E8C62' });
      await page.waitForTimeout(1600);
      // Gently interact with topic chip or scroll to show both star map & collection list
      const aiChip = page.locator('button:has-text("AI")').first();
      if (await aiChip.count()) {
        await aiChip.click().catch(() => {});
        await page.waitForTimeout(1100);
      }
      await page.evaluate(() => {
        const scroller = document.querySelector('main') || document.documentElement;
        scroller.scrollBy({ top: 340, behavior: 'smooth' });
      });
      await page.waitForTimeout(1500);

      // 3. 账本与财务概览 (/ledger -> /finance)
      await page.goto(`${BASE_URL}/ledger`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('main', { timeout: 10_000 });
      await installHud(page);
      await setHud(page, { label: '05 · 整数分 0 误差账本明细', dotColor: '#D97757' });
      await page.waitForTimeout(2000);

      await page.goto(`${BASE_URL}/finance`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('main', { timeout: 10_000 });
      await installHud(page);
      await setHud(page, { label: '05 · 财务概览与分类收支可视化', dotColor: '#D97757' });
      await page.waitForTimeout(2400);

      // 4. 订阅与续费提醒 (/subscriptions)
      await page.goto(`${BASE_URL}/subscriptions`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('main', { timeout: 10_000 });
      await installHud(page);
      await setHud(page, { label: '05 · 12 色订阅日历与续费提醒', dotColor: '#4E8C62' });
      await page.waitForTimeout(2600);

      // 5. 统一消息中心 (/messages) & Homelab 设备观测 (/devices)
      await page.goto(`${BASE_URL}/messages`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('main', { timeout: 10_000 });
      await installHud(page);
      await setHud(page, { label: '05 · 多渠道统一消息与草稿保护', dotColor: '#D97757' });
      await page.waitForTimeout(2200);

      await page.goto(`${BASE_URL}/devices`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('main', { timeout: 10_000 });
      await installHud(page);
      await setHud(page, { label: '05 · Homelab 设备与链路观测', dotColor: '#4E8C62' });
      await page.waitForTimeout(2200);

      const capture = await rec.stop();
      // Collect real /v1/* domain snapshots as verifiable execution trace
      const domainSnapshots = await page.evaluate(async () => {
        const endpoints = [
          '/v1/today',
          '/v1/collections?limit=5',
          '/v1/ledger/transactions?limit=5',
          '/v1/subscriptions',
          '/v1/homelab/devices',
        ];
        const results = {};
        for (const ep of endpoints) {
          try {
            const r = await fetch(ep);
            const data = await r.json();
            results[ep] = {
              status: r.status,
              itemCount: Array.isArray(data?.items) ? data.items.length : Array.isArray(data) ? data.length : Object.keys(data || {}).length,
            };
          } catch (err) {
            results[ep] = { status: 0, error: String(err) };
          }
        }
        return results;
      });
      const domText = await page.locator('body').innerText();
      writeFileSync(
        join(opts.outDir, '05-workbench-7-domains-tour.trace.json'),
        JSON.stringify({ clip: '05-workbench-7-domains-tour', kind: 'workbench-tour', phaseLog: capture.phaseLog, domainSnapshots }, null, 2),
      );
      writeFileSync(join(workDir, '05_dom.txt'), domText);

      const encoded = encodeCapture(capture, { clipName: '05-workbench-7-domains-tour', outDir: opts.outDir, workDir });
      manifest.clips.push({ id: '05', ...encoded });
      console.log('[rec] Clip 05 done:', JSON.stringify(encoded));
      await ctx.close();
    }

    // Merge with existing manifest when running --only so all 4 clips stay listed and Hero MP4 always re-stitches!
    const existingManifestPath = join(opts.outDir, 'manifest.json');
    if (opts.only && existsSync(existingManifestPath)) {
      const prev = JSON.parse(await import('node:fs').then((fs) => fs.readFileSync(existingManifestPath, 'utf8')));
      const byId = new Map((prev.clips || []).map((c) => [c.id, c]));
      for (const c of manifest.clips) byId.set(c.id, c);
      manifest.clips = ['01', '02', '03', '04', '05'].map((id) => byId.get(id)).filter(Boolean);
    }

    // =========================================================================
    // HERO VIDEO: Stitch all 4 clips with warm-paper chapter title cards
    // =========================================================================
    if (manifest.clips.length === 4) {
      console.log('\n[rec] Stitching cohesive Hero MP4...');
      manifest.hero = await stitchHeroVideo(browser, opts.outDir, workDir, manifest.clips);
      console.log('[rec] Hero MP4 done:', JSON.stringify(manifest.hero));
    }

    writeFileSync(join(opts.outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    console.log('\n[rec] ALL RECORDINGS COMPLETE!');
  } finally {
    await browser.close();
    child.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error('[rec] FAILED:', err);
  process.exit(1);
});
