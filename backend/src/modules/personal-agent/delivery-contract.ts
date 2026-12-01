import { extname } from 'node:path';
import { createHash } from 'node:crypto';
import type { AppContext } from '../../context.js';
import type { Migration } from '../../platform/db/db.js';
import { Errors } from '../../platform/errors.js';
import { newId } from '../../platform/ids.js';
import { acceptableContents, materialText } from './materials-policy.js';
import {
  DeliveryRequirements,
  StoredRequirements,
  inferRequirements,
  parseCount,
  parseFormats,
  revisedRequirements,
  type Requirements,
} from './delivery-requirements.js';
import { protectedInput, protectedText } from './pi-guard.js';
import { publicPageUrl } from './pi-privacy.js';
import { collectionIsReadable, portfolioIsReadable, readEvidenceRecord } from './pi-workspace.js';
import { taskModelAccess } from '../tasks/model-privacy.js';

export { DeliveryRequirements, inferRequirements };
export type WorkDraft = { body: string; citations: { label: string; href: string }[]; runIds: string[] };
type Contract = { version: number; taskVersion: number; requirements: StoredRequirements; draft: WorkDraft | null };
type Question = { id: string; decision_key: string | null; question: string };
export const deliveryMigration: Migration = {
  id: 'housebot_delivery_requirements_v1',
  sql: `CREATE TABLE personal_agent_delivery_contracts(
    task_id TEXT PRIMARY KEY REFERENCES personal_agent_tasks(task_id) ON DELETE CASCADE,
    version INTEGER NOT NULL DEFAULT 1, requirements TEXT NOT NULL, draft TEXT);
    CREATE TABLE personal_agent_delivery_questions(
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES personal_agent_tasks(task_id) ON DELETE CASCADE,
    version INTEGER NOT NULL, decision_key TEXT, question TEXT NOT NULL, answered INTEGER NOT NULL DEFAULT 0 CHECK(answered IN (0,1,2)));
    CREATE UNIQUE INDEX housebot_open_question ON personal_agent_delivery_questions(task_id) WHERE answered=0;
    CREATE INDEX housebot_questions_by_version ON personal_agent_delivery_questions(task_id,version,answered);
    ALTER TABLE agent_material_runs ADD COLUMN delivery_version INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE agent_material_runs ADD COLUMN task_version INTEGER;
    UPDATE agent_material_runs SET task_version=(SELECT version FROM tasks WHERE tasks.id=agent_material_runs.task_id AND tasks.owner_id=agent_material_runs.owner_id);`,
};

export function readContract(ctx: AppContext, owner: string, task: string): Contract {
  const row = ctx.db.get<{
    version: number | null;
    taskVersion: number;
    requirements: string | null;
    instruction: string;
    draft: string | null;
  }>(
    `SELECT c.version,t.version taskVersion,c.requirements,c.draft,a.instruction
    FROM personal_agent_tasks a JOIN tasks t ON t.id=a.task_id AND t.owner_id=a.owner_id LEFT JOIN personal_agent_delivery_contracts c ON c.task_id=a.task_id
    WHERE a.task_id=? AND a.owner_id=?`,
    [task, owner],
  );
  if (!row) throw Errors.notFound('委托');
  return {
    version: row.version ?? 1,
    taskVersion: row.taskVersion,
    requirements: row.requirements
      ? StoredRequirements.parse(JSON.parse(row.requirements))
      : inferRequirements(row.instruction),
    draft: row.draft ? (JSON.parse(row.draft) as WorkDraft) : null,
  };
}
export function freezeContract(ctx: AppContext, task: string, requirements: StoredRequirements) {
  ctx.db.run('INSERT INTO personal_agent_delivery_contracts(task_id,requirements) VALUES(?,?)', [
    task,
    JSON.stringify(requirements),
  ]);
}
export function openQuestion(ctx: AppContext, task: string, version: number): Question | undefined {
  return ctx.db.get<Question>(
    'SELECT id,decision_key,question FROM personal_agent_delivery_questions WHERE task_id=? AND version=? AND answered=0',
    [task, version],
  );
}
function decisionsFor(requirements: StoredRequirements) {
  return [
    ...(requirements.unresolved ?? []).map((issue) => ({
      key: issue.field + issue.artifact,
      question:
        issue.field === 'formats'
          ? '第 ' + (issue.artifact + 1) + ' 项附件需要哪种可下载格式？例如 CSV、PDF 或 XLSX。'
          : '第 ' + (issue.artifact + 1) + ' 项附件需要几份？请给出 1 到 16 的数量。',
    })),
    ...requirements.decisions.map((question, i) => ({ key: 'd' + (i + 1), question })),
  ];
}
export function deliveryStatus(ctx: AppContext, owner: string, task: string) {
  const { version, requirements } = readContract(ctx, owner, task);
  const answered = new Set(
    ctx.db
      .all<{
        decision_key: string;
      }>(
        'SELECT decision_key FROM personal_agent_delivery_questions WHERE task_id=? AND version=? AND answered=1 AND decision_key IS NOT NULL',
        [task, version],
      )
      .map((r) => r.decision_key),
  );
  return {
    version,
    artifacts: requirements.artifacts,
    decisions: decisionsFor(requirements).map((d) => ({ ...d, answered: answered.has(d.key) })),
  };
}
export function bodyLinks(body: string): string[] {
  return [...body.matchAll(/\]\(([^)]+)\)|https?:\/\/[^\s<>"）。，)\]]+/g)].map((m) => m[1] ?? m[0]);
}
export function readableDraft(ctx: AppContext, owner: string, draft: WorkDraft) {
  if (protectedInput(ctx, owner, draft.body) || protectedText(ctx, owner, JSON.stringify(draft))) return false;
  const hrefs = new Set(draft.citations.map((c) => c.href));
  if (bodyLinks(draft.body).some((href) => !hrefs.has(href))) return false;
  return draft.citations.every(({ href }) => {
    if (!href.startsWith('/')) return !!publicPageUrl(href);
    const target = /^\/tasks\/([\w-]+)\/edit$/.exec(href)?.[1];
    if (target) return taskModelAccess(ctx, owner, target) === 'public';
    const collection = /^\/collection\/(?:article|video)\/([\w-]+)$/.exec(href)?.[1];
    if (collection) return collectionIsReadable(ctx, owner, collection);
    const item = /^\/portfolio\/([\w-]+)$/.exec(href)?.[1];
    if (item) return portfolioIsReadable(ctx, owner, item);
    if (/^\/(?:assignments|courses|ledger)\/[\w-]+$/.test(href)) {
      try {
        readEvidenceRecord(ctx, owner, href);
        return true;
      } catch {
        return false;
      }
    }
    const subscription = /^\/subscriptions\/([\w-]+)$/.exec(href)?.[1];
    if (subscription)
      return !!ctx.db.get('SELECT 1 FROM subscriptions WHERE owner_id=? AND id=?', [owner, subscription]);
    return /^\/(?:tasks|today|inbox|search|collection|portfolio|timetable|assignments|subscriptions|homelab|connections|calendar(?:\/(?:day|week|month))?|ledger|finance|email|messages|footprints|journal|health)(?:\?[^#]*)?$/.test(
      href,
    );
  });
}
export function recordQuestion(
  ctx: AppContext,
  owner: string,
  task: string,
  reason: string,
  decisionKey?: string,
  draft?: WorkDraft,
) {
  if (protectedInput(ctx, owner, reason)) throw Errors.validation('问题含受保护资料，请在原工作台处理。');
  const status = deliveryStatus(ctx, owner, task);
  const decision = decisionKey ? status.decisions.find((d) => d.key === decisionKey && !d.answered) : undefined;
  if (decisionKey && !decision) throw Errors.conflict('DECISION_CHANGED', '这项决定已经变化，请重新查看原委托。');
  const question =
    decision && (decision.key.startsWith('formats') || decision.key.startsWith('count'))
      ? decision.question
      : decision && !reason.includes(decision.question)
        ? decision.question + '\n' + reason
        : reason;
  const prior = openQuestion(ctx, task, status.version);
  if (draft) {
    if (!readableDraft(ctx, owner, draft) || artifactProblem(ctx, owner, task, draft.runIds, false))
      throw Errors.validation('请引用已核实的来源和本版可下载的附件。');
    const contract = readContract(ctx, owner, task);
    ctx.db.run(
      `INSERT INTO personal_agent_delivery_contracts(task_id,version,requirements,draft) VALUES(?,?,?,?)
      ON CONFLICT(task_id) DO UPDATE SET draft=excluded.draft`,
      [task, contract.version, JSON.stringify(contract.requirements), JSON.stringify(draft)],
    );
  }
  if (prior?.question === question && prior.decision_key === (decision?.key ?? null)) return { id: prior.id, question };
  ctx.db.run('UPDATE personal_agent_delivery_questions SET answered=2 WHERE task_id=? AND answered=0', [task]);
  const id = newId('question');
  ctx.db.run(
    'INSERT INTO personal_agent_delivery_questions(id,task_id,version,decision_key,question) VALUES(?,?,?,?,?)',
    [id, task, status.version, decision?.key ?? null, question],
  );
  return { id, question };
}
export function amendContract(
  ctx: AppContext,
  owner: string,
  task: string,
  instruction: string,
  explicit?: Requirements,
) {
  const prev = readContract(ctx, owner, task);
  const updated = revisedRequirements(prev.requirements, instruction, explicit);
  const open = openQuestion(ctx, task, prev.version);
  ctx.db.run('UPDATE personal_agent_delivery_questions SET answered=2 WHERE task_id=? AND answered=0', [task]);
  ctx.db.run(
    `INSERT INTO personal_agent_delivery_contracts(task_id,version,requirements) VALUES(?,?,?)
    ON CONFLICT(task_id) DO UPDATE SET version=excluded.version,requirements=excluded.requirements`,
    [task, prev.version + 1, JSON.stringify(updated)],
  );
  if (!open) return;
  const old = decisionsFor(prev.requirements).find((d) => d.key === open.decision_key);
  const linked = old && decisionsFor(updated).find((d) => d.question === old.question);
  if (open.decision_key && !linked) return;
  return recordQuestion(ctx, owner, task, open.question, linked?.key).question;
}
export function answerQuestion(
  ctx: AppContext,
  owner: string,
  task: string,
  answer: string,
  expected?: string,
  viaHttp = false,
) {
  const { version, requirements } = readContract(ctx, owner, task);
  const q = openQuestion(ctx, task, version);
  if (
    (expected && q?.id !== expected) ||
    (viaHttp &&
      q &&
      !expected &&
      (q.decision_key ||
        ctx.db.get(
          'SELECT 1 FROM personal_agent_delivery_questions WHERE task_id=? AND id<>? AND (decision_key IS NOT NULL OR question<>?) LIMIT 1',
          [task, q.id, q.question],
        )))
  )
    throw Errors.conflict('QUESTION_CHANGED', '问题已更新，请查看当前问题再回答。');
  if (!q) return; // Existing waiting assignments predate question IDs.
  if (
    q.decision_key &&
    /^(?:(?:我|我也)?(?:还没|尚未)(?:想好|决定|确定)|(?:我)?(?:不确定|不知道|不清楚)|待定|稍后再(?:定|说)|再等等|undecided|not yet)[。.!！]?$/i.test(
      answer.trim(),
    )
  )
    throw Errors.validation('这项决定仍待确认，请选定后再提交。');
  const issue = requirements.unresolved?.find((i) => i.field + i.artifact === q.decision_key);
  if (issue) {
    const file = requirements.artifacts[issue.artifact]!;
    if (issue.field === 'formats') {
      const formats = parseFormats(answer);
      if (!formats.length && !/格式不限|任意格式|any format/i.test(answer))
        throw Errors.validation('请写明可下载的文件格式，例如 CSV 或 PDF。');
      if (file.name && !formats.includes(extname(file.name).slice(1).toLowerCase()))
        throw Errors.validation('请在修订委托时一并更新所需文件名。');
      file.formats = formats;
    } else {
      const count = parseCount(answer);
      if (!count || (file.name && count !== 1)) throw Errors.validation('请写明附件的准确数量。');
      file.count = count;
    }
    if (
      !DeliveryRequirements.safeParse({ artifacts: requirements.artifacts, decisions: requirements.decisions }).success
    )
      throw Errors.validation('附件要求超过了本次委托可交付的数量。');
    requirements.unresolved = requirements.unresolved!.filter((i) => i !== issue);
    ctx.db.run('UPDATE personal_agent_delivery_contracts SET requirements=? WHERE task_id=?', [
      JSON.stringify(requirements),
      task,
    ]);
  }
  ctx.db.run(
    'UPDATE personal_agent_delivery_questions SET answered=1 WHERE task_id=? AND version=? AND id=? AND answered=0',
    [task, version, q.id],
  );
}

export function artifactProblem(
  ctx: AppContext,
  owner: string,
  task: string,
  ids: string[],
  final: boolean,
): string | undefined {
  const { version, taskVersion, requirements } = readContract(ctx, owner, task);
  const rows = ctx.db.all<{ name: string; bytes: Uint8Array; sha: string; size: number }>(
    `SELECT name,output_bytes bytes,output_sha256 sha,output_size size FROM agent_material_runs
 WHERE owner_id=? AND task_id=? AND delivery_version=? AND task_version=? AND artifact_id IS NOT NULL AND error_code IS NULL AND id IN (SELECT value FROM json_each(?))`,
    [owner, task, version, taskVersion, JSON.stringify(ids)],
  );
  if (
    rows.length !== ids.length ||
    rows.some((r) => {
      if (!r.bytes?.length || r.size !== r.bytes.length || createHash('sha256').update(r.bytes).digest('hex') !== r.sha)
        return true;
      const bytes = Buffer.from(r.bytes);
      if (!acceptableContents(r.name, bytes)) return true;
      const text = materialText(r.name, bytes);
      if (text !== null && !text.trim()) return true;
      if (text !== null && /\.(?:json|ipynb)$/i.test(r.name)) {
        try {
          JSON.parse(text);
        } catch {
          return true;
        }
      }
      return false;
    })
  )
    return '附件须来自本版原委托成功生成、可下载的文件。请重新生成并引用对应 runId。';
  if (!final) return;
  const files = [...new Set(rows.map((r) => r.name))];
  // Match the most restrictive specifications first, with backtracking for
  // overlapping format alternatives (several files may share one extension).
  const specs = requirements.artifacts
    .flatMap((file) => Array.from({ length: file.count ?? 1 }, () => file))
    .sort((a, b) => Number(!!b.name) - Number(!!a.name) || (a.formats.length || 99) - (b.formats.length || 99));
  const match = (spec: (typeof specs)[number], name: string) =>
    (!spec.name || name === spec.name) &&
    (!spec.formats.length || spec.formats.includes(extname(name).slice(1).toLowerCase()));
  const assigned = new Map<number, number>();
  function place(i: number, seen: Set<number>): boolean {
    for (let j = 0; j < files.length; j++) {
      if (seen.has(j) || !match(specs[i]!, files[j]!)) continue;
      seen.add(j);
      const prior = assigned.get(j);
      if (prior === undefined || place(prior, seen)) {
        assigned.set(j, i);
        return true;
      }
    }
    return false;
  }
  const missing = specs.findIndex((_, i) => !place(i, new Set()));
  if (missing >= 0) {
    const s = specs[missing]!;
    return '仍缺少必交附件：' + (s.name || s.formats.join(' 或 ') || '可下载文件') + '。请生成后把 runId 随正文交回。';
  }
}
