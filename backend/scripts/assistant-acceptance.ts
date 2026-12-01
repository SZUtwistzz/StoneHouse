import { randomBytes, createHash } from 'node:crypto';
import { mkdtempSync, rmSync, existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { AppContext } from '../src/context.js';
import { DEMO_IDS, DEMO_NOW, seedDemo1119 } from '../src/scenarios/demo-1119.js';
import { createTask } from '../src/modules/tasks/service.js';
import { delegate } from '../src/modules/personal-agent/store.js';
import { piModelReady } from '../src/modules/personal-agent/pi.js';

type Receipt = { taskId: string; sourceId: string };
const owner = DEMO_IDS.owner;
const args = process.argv.slice(2);
const mode = args[0] ?? 'model';
const idPattern = /^tsk_[0-9a-hjkmnp-tv-z]{26}$/;
const config = (path: string) =>
  loadConfig(
    { ...process.env, NODE_ENV: 'development', LOG_LEVEL: 'silent', DATABASE_PATH: path, DEV_AUTO_LOGIN: 'false' },
    { demoClockMs: DEMO_NOW },
  );
function fixture(path: string, readOnly = true) {
  if (!existsSync(path)) throw Error('找不到隔离验收数据库。');
  const actual = realpathSync(path);
  if (actual === '/data/mail.db' || actual.startsWith('/srv/stone-house-private/'))
    throw Error('请使用独立的课程验收目录。');
  const db = new DatabaseSync(actual, { readOnly });
  if (
    !db.prepare('SELECT 1 FROM owners WHERE id=? AND (SELECT COUNT(*) FROM owners)=1').get(owner) ||
    !db.prepare("SELECT 1 FROM connections WHERE owner_id=? AND adapter='mock-lms'").get(owner)
  ) {
    db.close();
    throw Error('需要单所有者的 Stone House 课程样例库。');
  }
  return db;
}
function proof(ctx: AppContext): Receipt {
  const tag = randomBytes(4).toString('hex'),
    check = randomBytes(4).toString('hex');
  return ctx.db.tx(() => {
    const source = createTask(ctx, owner, {
      title: '验收资料 ' + tag + ' · 批次 ' + check,
      notes: '合成的课程材料。',
      dueAt: null,
      reminderOffsetMinutes: null,
    });
    const id = delegate(ctx, owner, {
      title: '核对资料批次 ' + tag,
      instruction:
        '在个人待办中查找标题含「验收资料 ' +
        tag +
        '」的资料。请从 /tasks/' + source.id + '/edit 核对原件。正文只写一行「批次编号」和标题中的编号，附上这一个原件的详情链接。此项成果需要独立复核。',
    });
    return { taskId: id, sourceId: source.id };
  });
}
function inspect(path: string, receipt: Receipt, requirePhone: boolean) {
  if (!idPattern.test(receipt.taskId) || !idPattern.test(receipt.sourceId))
    throw Error('需要创建验收时返回的待办编号和资料编号。');
  const db = fixture(path);
  try {
    const source = db.prepare('SELECT title FROM tasks WHERE owner_id=? AND id=?').get(owner, receipt.sourceId);
    const match = /^验收资料 ([0-9a-f]{8}) · 批次 ([0-9a-f]{8})$/.exec(String(source?.title));
    if (!match) throw Error('找不到本次验收资料。');
    const task = db.prepare('SELECT completed,title FROM tasks WHERE owner_id=? AND id=?').get(owner, receipt.taskId);
    if (task?.title !== '核对资料批次 ' + match[1]) throw Error('这两个编号属于不同场次。');
    const revision = db
      .prepare('SELECT id,body,citations FROM personal_agent_revisions WHERE task_id=? ORDER BY number DESC LIMIT 1')
      .get(receipt.taskId);
    const charged = db
      .prepare(
        `SELECT SUM(input_tokens+output_tokens) AS n FROM ai_model_charges WHERE owner_id=? AND task=?
      AND charged_microcents IS NOT NULL`,
      )
      .get(owner, 'pi.task:' + receipt.taskId);
    const actualModel = Number(charged?.n) > 0;
    const draft = db.prepare("SELECT status,payload,stage_error,issues FROM personal_agent_candidates WHERE task_id=? AND owner_id=? ORDER BY rowid DESC LIMIT 1").get(receipt.taskId,owner);
    const review = db.prepare(`SELECT COUNT(*) AS calls,COALESCE(SUM(c.input_tokens+c.output_tokens),0) AS tokens,
      COALESCE(SUM(COALESCE(c.charged_microcents,c.reserved_microcents)),0) AS microcents
      FROM ai_model_charges c JOIN personal_agent_candidates d ON d.id=c.candidate_id
      WHERE d.task_id=? AND d.owner_id=?`).get(receipt.taskId,owner);
    const draftOutput = draft && JSON.parse(String(draft.payload)) as {body?:string;citations?:{href:string}[]};
    const body = requirePhone ? revision?.body : draftOutput?.body;
    const links = requirePhone && revision ? JSON.parse(String(revision.citations)) as {href:string}[] : draftOutput?.citations;
    const evidence = !!body && String(body).includes(match[2]!) && (links ?? []).some(
        (c) => c.href === '/tasks/' + receipt.sourceId + '/edit',
      );
    const noticeId =
      revision &&
      createHash('sha256')
        .update(JSON.stringify([owner, 'revision:' + revision.id]))
        .digest('hex');
    const submitted =
      !!noticeId &&
      !!db
        .prepare('SELECT 1 FROM personal_agent_outbox WHERE id=? AND owner_id=? AND task_id=?')
        .get(noticeId, owner, receipt.taskId);
    const phone =
      noticeId &&
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM ops_assistant_deliveries WHERE outbox_id=? AND accepted_at IS NOT NULL AND opened_at IS NOT NULL`,
        )
        .get(noticeId);
    const opened = !!phone && Number(phone.n) > 0;
    console.log(
      JSON.stringify(
        {
          taskId: receipt.taskId,
          realModelTokens: Number(charged?.n ?? 0),
          verifiedSource: evidence,
          taskRuns: db.prepare('SELECT status,error_code AS error,decision_kind AS decision,rounds,tool_names AS tools FROM personal_agent_runs WHERE owner_id=? AND task_id=? ORDER BY created_at').all(owner,receipt.taskId),
          draftStatus: draft?.status ?? null,
          reviewError: draft?.stage_error ?? null,
          ...(mode === 'model' && draft ? {syntheticReviewItems: JSON.parse(String(draft.issues))} : {}),
          reviewCalls: Number(review?.calls ?? 0), reviewTokens: Number(review?.tokens ?? 0),
          reviewCostCny: Number(review?.microcents ?? 0) / 100_000_000,
          completed: task?.completed === 1,
          notificationQueued: submitted,
          appleAcceptedAndOpenedOnDevice: opened,
        },
        null,
        2,
      ),
    );
    if (!actualModel || !evidence) throw Error('尚未取得本场的真实模型用量及正确来源。');
    if (requirePhone ? task?.completed !== 1 || !submitted : !draft || draft.status!=='ready' || !Number(review?.tokens) || !!revision || task?.completed !== 0 || submitted)
      throw Error('成果草稿、本人确认或交付回执与本次验收阶段不符。');
    if (requirePhone && (!opened || !args.includes('--saw-lock-screen')))
      throw Error(
        '通关还需要同一台 iPhone 的 Apple 接受回执、打开原待办记录，以及本人看到锁屏通知后指定 --saw-lock-screen。',
      );
    console.log(requirePhone ? '本场端到端实战通过。' : '真实模型已生成带来源的草稿，原待办等待本人确认。');
  } finally {
    db.close();
  }
}
async function runWorker(path: string) {
  await new Promise<void>((ok, fail) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli/personal-agent.ts', '--once'], {
      env: {
        ...process.env,
        NODE_ENV: 'development',
        LOG_LEVEL: 'silent',
        DATABASE_PATH: path,
        DEMO_CLOCK: new Date(DEMO_NOW).toISOString(),
        DEV_AUTO_LOGIN: 'false',
      },
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    const timeout = setTimeout(() => child.kill('SIGTERM'), 240_000);
    child.once('error', (e) => {
      clearTimeout(timeout);
      fail(e);
    });
    child.once('exit', (code) => {
      clearTimeout(timeout);
      if (code === 0) ok();
      else fail(Error('独立助手进程未正常结束。'));
    });
  });
}
async function main() {
  if (mode === 'model') {
    const dir = mkdtempSync(join(tmpdir(), 'stonehouse-pi-exam-'));
    const path = join(dir, 'workbench.db');
    try {
      const app = await buildApp(config(path));
      let receipt: Receipt;
      try {
        await seedDemo1119(app.ctx);
        if (!piModelReady(app.ctx, owner))
          throw Error('真实模型尚未就绪，请在本机 backend/.env.local 配置工作台支持的模型凭据和预算。');
        receipt = proof(app.ctx);
      } finally {
        await app.close();
      }
      await runWorker(path);
      inspect(path, receipt, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } else if (mode === 'phone') {
    const launcher = await import(new URL('./assistant-phone-lab.mjs', import.meta.url).href);
    await launcher.startPhoneLab();
  } else if (mode === 'prepare' && args[1]) {
    const path = resolve(args[1]);
    fixture(path).close();
    const app = await buildApp(config(path), { assistantWorker: true });
    try {
      console.log(JSON.stringify(proof(app.ctx), null, 2));
    } finally {
      await app.close();
    }
  } else if (mode === 'verify' && args[1] && args[2] && args[3]) {
    inspect(resolve(args[1]), { taskId: args[2], sourceId: args[3] }, true);
  } else
    throw Error(
      '用法：assistant:acceptance -- model ｜ phone ｜ prepare <隔离库> ｜ verify <隔离库> <待办ID> <资料ID> --saw-lock-screen',
    );
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : '验收未通过。');
  process.exitCode = 1;
});
