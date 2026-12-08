/**
 * Renders the finalized V1-C Hero Cover (`docs/assets/demo/00-stonehouse-hero-poster.png`)
 * with a crisp 2x retina HUD-free screenshot of the Stone House `/housebot` screen,
 * and re-stitches `docs/assets/demo/00-stonehouse-hero-demo.mp4` with the cover as opening frame
 * and clean Chinese chapter cards (replacing "Plan-Then-Execute").
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const demoDir = resolve(repoRoot, 'docs/assets/demo');
const workDir = resolve(repoRoot, '.showcase-tmp/hero-cover');
const PORT = 5196;
const BASE_URL = `http://127.0.0.1:${PORT}`;

function dataUri(absPath, mime) {
  return `data:${mime};base64,${readFileSync(absPath).toString('base64')}`;
}

async function captureRetinaHouseBot(browser, outPng) {
  const dbPath = join(workDir, 'cover-capture.db');
  const child = spawn(
    process.execPath,
    [join(__dirname, 'showcase-server.mjs'), '--port', String(PORT), '--db', dbPath, '--owner-name', '林屿', '--no-worker'],
    { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  try {
    await new Promise((resolveReady, rejectReady) => {
      let stderr = '';
      const timer = setTimeout(() => rejectReady(new Error(`Server timeout:\n${stderr}`)), 15_000);
      child.stdout.on('data', (chunk) => {
        if (chunk.toString().includes('"ready":true')) {
          clearTimeout(timer);
          resolveReady();
        }
      });
      child.stderr.on('data', (c) => (stderr += c.toString()));
    });

    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 2,
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
    });
    const page = await ctx.newPage();
    await page.goto(`${BASE_URL}/today`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(250);
    await page.evaluate(async () => {
      await fetch('/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'stonehouse-demo', deviceName: 'cover-capture', mode: 'cookie' }),
      });
    });
    await page.goto(`${BASE_URL}/housebot`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('textarea', { timeout: 10_000 });
    await page.waitForTimeout(900);
    // Collapse sidebar so HouseBot canvas is centered and generously proportioned.
    const sidebarToggle = page.locator('button[aria-label*="侧栏"], button[title*="侧栏"]').first();
    if (await sidebarToggle.count()) await sidebarToggle.click().catch(() => {});
    else await page.keyboard.press('Meta+Backslash');
    await page.waitForTimeout(500);
    await page.screenshot({ path: outPng });
    await ctx.close();
  } finally {
    child.kill('SIGTERM');
  }
}

async function renderCoverV1C(browser, housebotPng, outPng) {
  const iconSvg = dataUri(join(repoRoot, 'frontend/public/icons/stone-house-icon.svg'), 'image/svg+xml');
  const uiUri = dataUri(housebotPng, 'image/png');

  const html = `<!doctype html><html><head><style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      width: 1280px;
      height: 720px;
      overflow: hidden;
      background: radial-gradient(circle at 86% 18%, #F3E5D8 0%, #FAF8F5 48%, #F5F1EA 100%);
      color: #1C1917;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif;
      -webkit-font-smoothing: antialiased;
      position: relative;
    }
    .serif { font-family: "Songti SC", "STSong", "Noto Serif SC", Georgia, serif; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
    .layout {
      width: 100%;
      height: 100%;
      display: flex;
      align-items: center;
      padding-left: 74px;
      position: relative;
    }
    .left {
      width: 450px;
      height: 540px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      z-index: 3;
      flex-shrink: 0;
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      font-size: 16px;
      font-weight: 600;
      color: #292524;
      letter-spacing: -0.01em;
    }
    .brand img { width: 26px; height: 26px; }
    .hero-copy {
      display: flex;
      flex-direction: column;
      gap: 22px;
    }
    h1 {
      font-size: 56px;
      line-height: 1.1;
      font-weight: 700;
      letter-spacing: -0.03em;
      color: #1C1917;
    }
    h1 .en-sub {
      display: block;
      font-size: 46px;
      font-weight: 400;
      color: #C85A34;
      margin-top: 6px;
      letter-spacing: -0.02em;
    }
    .rule {
      width: 44px;
      height: 2px;
      background: #D97757;
      opacity: 0.72;
    }
    .sub {
      font-size: 19px;
      line-height: 1.65;
      color: #57534E;
      font-weight: 400;
    }
    .whisper {
      display: inline-flex;
      align-items: center;
      gap: 9px;
      font-size: 13px;
      color: #8A8178;
      letter-spacing: 0.03em;
    }
    .whisper .dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #C85A34;
    }
    /* Crisp full-framed window on the right so the centered HouseBot mascot & composer are 100% visible */
    .stage {
      position: absolute;
      left: 536px;
      top: 86px;
      width: 716px;
      z-index: 2;
    }
    .window {
      width: 100%;
      border-radius: 18px;
      overflow: hidden;
      background: #FFFFFF;
      border: 1px solid rgba(28, 25, 23, 0.09);
      box-shadow:
        0 38px 86px rgba(28, 25, 23, 0.13),
        0 10px 24px rgba(28, 25, 23, 0.06);
    }
    .win-bar {
      height: 30px;
      background: #F4F0E9;
      border-bottom: 1px solid #EAE4DB;
      display: flex;
      align-items: center;
      padding: 0 15px;
      gap: 7px;
    }
    .win-dot { width: 8.5px; height: 8.5px; border-radius: 50%; background: #D8D1C7; }
    .window img.ui { display: block; width: 100%; height: auto; }
  </style></head><body>
    <div class="layout">
      <div class="left">
        <div class="brand"><img src="${iconSvg}" alt="" /><span>Stone House</span></div>
        <div class="hero-copy">
          <h1 class="serif">Stone House<span class="en-sub">Personal Agent</span></h1>
          <div class="rule"></div>
          <p class="sub">打开今天，三秒看清下一步——<br/>其余的，交给有边界的 HouseBot。</p>
        </div>
        <div class="whisper mono"><span class="dot"></span><span>Production Build · Real Tool Trace</span></div>
      </div>
      <div class="stage">
        <div class="window">
          <div class="win-bar"><span class="win-dot"></span><span class="win-dot"></span><span class="win-dot"></span></div>
          <img class="ui" src="${uiUri}" alt="" />
        </div>
      </div>
    </div>
  </body></html>`;

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.setContent(html, { waitUntil: 'load' });
  await page.waitForTimeout(150);
  await page.screenshot({ path: outPng });
  await ctx.close();
}

async function renderChapterCard(browser, idx, title, subtitle) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.setContent(`
    <html><body style="margin:0;width:1280px;height:720px;background:#FAF8F5;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Noto Sans SC',sans-serif;color:#1C1917;">
      <div style="max-width:860px;text-align:left;padding:48px 56px;border-left:4px solid #D97757;">
        <div style="font-size:15px;font-weight:600;letter-spacing:0.12em;color:#C85A34;margin-bottom:14px;">STONE HOUSE · HOUSEBOT · ${idx}</div>
        <div style="font-size:42px;font-weight:700;line-height:1.25;margin-bottom:16px;font-family:'Songti SC','STSong','Noto Serif SC',Georgia,serif;">${title}</div>
        <div style="font-size:20px;line-height:1.6;color:#57534E;">${subtitle}</div>
      </div>
    </body></html>
  `);
  const pngPath = join(workDir, `chapter_${idx}.png`);
  const mp4Path = join(workDir, `chapter_${idx}.mp4`);
  await page.screenshot({ path: pngPath });
  await ctx.close();
  execFileSync(
    'ffmpeg',
    [
      '-y', '-loop', '1', '-i', pngPath, '-t', '1.5',
      '-vf', 'fps=30,format=yuv420p,fade=t=in:st=0:d=0.25,fade=t=out:st=1.2:d=0.3',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-movflags', '+faststart', mp4Path,
    ],
    { stdio: 'pipe' },
  );
  return mp4Path;
}

async function main() {
  if (existsSync(workDir)) rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });

  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--disable-gpu-sandbox', '--font-render-hinting=none'],
  });

  try {
    const housebotPng = join(workDir, 'housebot-2x-clean.png');
    console.log('[cover] Capturing clean 2x retina /housebot screen...');
    await captureRetinaHouseBot(browser, housebotPng);

    const heroPosterPath = join(demoDir, '00-stonehouse-hero-poster.png');
    console.log('[cover] Rendering finalized V1-C Hero Cover...');
    await renderCoverV1C(browser, housebotPng, heroPosterPath);

    // Encode opening cover clip (2.2s smooth hold + fade out into chapter 01)
    const coverMp4 = join(workDir, 'opening_cover.mp4');
    execFileSync(
      'ffmpeg',
      [
        '-y', '-loop', '1', '-i', heroPosterPath, '-t', '2.2',
        '-vf', 'fps=30,scale=1280:720:flags=lanczos,format=yuv420p,fade=t=in:st=0:d=0.25,fade=t=out:st=1.85:d=0.35',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-movflags', '+faststart', coverMp4,
      ],
      { stdio: 'pipe' },
    );

    const chapters = [
      ['01', '跨 7 域查证与实时步骤勾选', '单条永续对话流先拆步再逐项勾掉 · SQLite/FTS5 直读课表、邮件与账本并附可点击出处', join(demoDir, '01-plan-and-multidomain-stream.mp4')],
      ['02', 'L0–L3 分级权限与污点追踪防御', '主人亲口 L1 零摩擦落库 · 第三方邮件提示词注入自动隔离 · L3 外发代码级硬阻断', join(demoDir, '02-l0-l3-taint-governance.mp4')],
      ['03', '分层长期记忆 /memories 与 Wasm 技能', 'Tier-1/Tier-2 虚拟记忆文件树与永久遗忘 · QuickJS Wasm 沙箱技能 · 只读例行任务', join(demoDir, '03-memory-and-wasm-skills.mp4')],
      ['04', '13:50 临近改期 SSE 实时重排', '外部截止变更经同步与 SSE 跨端重排 · 非模态 ⌘J 停靠助手同屏响应', join(demoDir, '04-live-sse-reschedule-and-docked-agent.mp4')],
      ...(existsSync(join(demoDir, '05-workbench-7-domains-tour.mp4'))
        ? [['05', '七大业务域全览：日程、收藏星图、账本与订阅', '日程课表 · 知识星图与收藏库 · 整数分 0 误差账本与财务概览 · 12 色订阅日历 · 统一消息与 Homelab', join(demoDir, '05-workbench-7-domains-tour.mp4')]]
        : []),
    ];

    const segments = [coverMp4];
    for (const [idx, title, sub, clipMp4] of chapters) {
      const cardMp4 = await renderChapterCard(browser, idx, title, sub);
      segments.push(cardMp4, clipMp4);
    }

    const concatFile = join(workDir, 'hero_concat.txt');
    writeFileSync(concatFile, segments.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n') + '\n');

    const heroMp4 = join(demoDir, '00-stonehouse-hero-demo.mp4');
    console.log('[cover] Re-stitching 00-stonehouse-hero-demo.mp4...');
    execFileSync(
      'ffmpeg',
      [
        '-y', '-f', 'concat', '-safe', '0', '-i', concatFile,
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
        heroMp4,
      ],
      { stdio: 'pipe' },
    );

    // Update manifest.json hero metadata
    const manifestPath = join(demoDir, 'manifest.json');
    if (existsSync(manifestPath)) {
      const m = JSON.parse(readFileSync(manifestPath, 'utf8'));
      m.hero = {
        path: heroMp4,
        poster: heroPosterPath,
        mb: Number((statSync(heroMp4).size / (1024 * 1024)).toFixed(2)),
      };
      writeFileSync(manifestPath, JSON.stringify(m, null, 2));
    }

    console.log(
      JSON.stringify({
        poster: heroPosterPath,
        posterKB: Math.round(statSync(heroPosterPath).size / 1024),
        heroMp4,
        heroMB: Number((statSync(heroMp4).size / (1024 * 1024)).toFixed(2)),
      }),
    );
  } finally {
    await browser.close();
    rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
