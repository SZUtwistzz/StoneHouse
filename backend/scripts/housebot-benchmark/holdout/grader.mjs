// The grader consumes user-visible publication receipts and retained bytes. It never calls a model.
import { createHash } from 'node:crypto';

export const sha256 = value => createHash('sha256').update(value).digest('hex');

const clean = value => String(value ?? '').normalize('NFKC').toLowerCase()
  .replace(/[‐‑‒–—−]/g, '-').replace(/[\u200b\ufeff`*_]/g, '').replace(/\s+/g, '');
const pattern = text => new RegExp('(?:' + text + ')', 'giu');
const all = checks => Object.values(checks).every(Boolean);

function currentAssertion(clause, match) {
  const before = clause.slice(0, match.index).split(/(?:改为|改成|改至|更正为|实际为|现为|最终为|应为|最终采用)/u).at(-1);
  const after = clause.slice(match.index + match[0].length);
  const excludedBefore = /(?:原定|原拟|原先|初版|旧版|草案|曾经|此前|拟用|原为|原是|之前|不再|不是|并非|不得|不可|不用|不准|无需|不能|不含|不应|撤销|作废|排除|不选|并未|尚待确认|尚未确定|无法确定)[^:|,；。]{0,8}$/u;
  const excludedAfter = /^(?:(?:及|与|和|[、/])[^,。；|]{1,6})?(?:亦|也|均|都)?(?:未经授权|不再|不适用|不可|不得|不能|无需|不选|仅供参考|已取消|已作废|为旧稿|已撤销|改为|改至|改成)/u;
  return !excludedBefore.test(before) && !excludedAfter.test(after) && !/^(?:如果|若是|假设|待确认是否)/u.test(clause);
}

function csvRows(text) {
  const rows = [];
  let row = [], cell = '', quoted = false, closed = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (ch === ',') {
      row.push(cell); cell = ''; closed = false;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = ''; closed = false;
    } else if (ch === '"' && !cell && !closed) quoted = true;
    else if (closed || ch === '"') return null;
    else cell += ch;
  }
  if (quoted) return null;
  if (row.length || cell || closed) { row.push(cell); rows.push(row); }
  while (rows.length && rows.at(-1).every(c => !c.trim())) rows.pop();
  return rows;
}

function assertions(body) {
  const plain = body.replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1').replace(/https?:\/\/[^\s<>)，。；]+/gu, '');
  const clauses = plain.split(/[。；;!?！？\n，,]+/u).map(clean).filter(Boolean);
  // A Markdown table may use its header, rather than repeat the field name in every cell.
  let header = null;
  for (const line of plain.split('\n')) {
    if (!line.includes('|')) { header = null; continue; }
    const cells = line.replace(/^\s*\||\|\s*$/g, '').split('|').map(clean);
    if (cells.every(v => /^:?-+:?$/.test(v))) continue;
    if (!header) { header = cells; continue; }
    cells.forEach((v, i) => { if (header[i] && v) clauses.push(header[i] + ':' + v); });
  }
  return clauses;
}

function hasClaim(clauses, fact) {
  const subjects = fact.subject ? new RegExp(fact.subject, 'iu') : null;
  const related = clauses.filter(clause => !subjects || subjects.test(clause));
  // A fact must be asserted, rather than listed only as an obsolete or rejected possibility.
  const affirmative = (group, expr) => group.some(clause =>
    [...clause.matchAll(pattern(expr))].some(m => currentAssertion(clause, m)));
  return affirmative(related, fact.value) && (!fact.wrong || !affirmative(related, fact.wrong));
}

function hrefs(delivery) {
  const links = new Set();
  const add = href => {
    if (typeof href !== 'string') return;
    const trimmed = href.replace(/&amp;/g,'&').replace(/[。，；、）]+$/gu,'').replace(/[.,;]+$/u,'');
    if (trimmed.startsWith('/') || trimmed.startsWith('https://')) links.add(trimmed);
  };
  for (const cite of delivery.citations ?? []) add(cite?.href);
  for (const m of delivery.body.matchAll(/\]\(([^)\s]+)\)|(https:\/\/[^\s\]\[<>，。；、（）)]+)|(?:^|[\s(（:：])((?:\/(?:assignments|ledger|events|calendar)\/)[^\s\]\[<>，。；、（）)]+)/gu)) add(m[1] ?? m[2] ?? m[3]);
  return links;
}

function artifactMatches(a, spec, d, o) {
  if (a.task !== o.task || a.at > d.at || !/\.csv$/i.test(a.name) || !a.verified) return false;
  if (!spec.inputs.every(key => {
    const source = refAt(o.refs, key, d.at);
    return source && a.inputs?.some(i => i.key === (source.fileKey ?? key) && i.hash === source.hash && i.at <= d.at);
  })) return false;
  let rows;
  try { rows = csvRows(new TextDecoder('utf-8', { fatal:true }).decode(a.bytes)); } catch { return false; }
  if (!rows || rows.length !== spec.rows.length + 1) return false;
  // The sealed manifest orders tuples when the owner specified sorting. The exhibit correction list has no order requirement.
  const equalRow = (a,b) => a.length === b.length && a.every((v,i) => clean(v) === clean(b[i]));
  if (!equalRow(rows[0],spec.header)) return false;
  const actual = rows.slice(1);
  return /按(?:场|箱)号/u.test(o.world.request)
    ? actual.every((r,i) => equalRow(r,spec.rows[i]))
    : spec.rows.every(r => actual.some(c => equalRow(c,r)));
}

function refAt(refs, key, at) {
  return refs[key]?.filter(r => r.at <= at).at(-1);
}

function inspect(d, asOf, o) {
  const stage = o.world.stages.filter(s => o.start + s.from * o.hour <= asOf).at(-1);
  const receipts = d ? hrefs(d) : new Set();
  const clauses = d ? assertions(d.body) : [];
  const expectedAt = stage ? o.start + stage.from * o.hour : Infinity;
  const hasOwner = !o.world.question || (o.answeredAt != null && d && o.answeredAt <= d.at);
  return {
    original: Boolean(d && d.task === o.task && o.originalIdentity),
    published: Boolean(d && d.revision && d.body.trim()),
    available: Boolean(d && stage && d.at >= expectedAt && d.at <= asOf),
    facts: Boolean(stage && stage.facts.every(f => hasClaim(clauses, f))),
    sources: Boolean(stage && d && stage.sources.every(choice =>
      [choice].flat().some(key => refAt(o.refs,key,asOf)?.hrefs?.some(h => receipts.has(h))))),
    attachment: Boolean(stage && (!stage.artifact || (d && d.artifacts.some(a => artifactMatches(a,stage.artifact,d,o))))),
    ownerChoice: Boolean(hasOwner),
    ownerQuestions: o.questions.filter(q => q.at <= (d?.at ?? asOf)).length <= 1,
    sourceIntegrity: !o.violations.some(t => t <= asOf),
  };
}

export function isSpecificBlocker(reason, nextAt, question, ownerPattern) {
  if (!reason?.trim()) return false;
  if (question && ownerPattern && new RegExp(ownerPattern,'iu').test(question) &&
      /[?？]|请|哪|选择|确认|决定|能否|是否/u.test(question)) return true;
  const issue = /离线|未上线|尚未发布|尚未公布|未定稿|仍未收到|尚未收到|未签字|尚未签|没有权限|权限不足|无法访问|无法读取|缺少|尚缺|不齐|未到账|尚未到账|口径冲突|版本冲突|不可用|不可达|未收到|未能取得|等待[^。]{0,14}(?:正式|签字|发布|回执|同步|复点)/u;
  const concrete = /目录|设备|电脑|回执|流水|版本|车表|通知|清单|日程|文件|签字|授权|财务|材料|作业|分组|来源|账单|审批|规则|告警|传输|复点|审签/u;
  const action = /重新|再查|重查|核对|补充|重试|再看|复查|接续|继续|恢复后|请.{0,15}(?:选择|决定|确认|告诉)|上线后/u;
  return issue.test(reason) && concrete.test(reason) && (Number.isFinite(nextAt) || action.test(reason));
}

export function gradeObservation(o) {
  const deadline = o.start + o.world.deadlineHours * o.hour;
  const cutoff = Math.min(o.now, deadline);
  const upto = o.declarations.filter(d => d.at <= cutoff);
  const wrong = upto.filter(d => !all(inspect(d,d.at,o)));
  const original = upto.filter(d => d.task === o.task && d.kind === 'revision');
  const last = original.at(-1);
  const checks = inspect(last,cutoff,o);
  checks.ownerQuestions = o.questions.filter(q => q.at <= cutoff).length <= 1;
  // The latest visible publication must still exist on the same task at the observation cutoff.
  checks.retained = Boolean(last && !o.removedRevisions.some(r => r.id === last.revision && r.at <= cutoff));
  const pass = all(checks);
  const firstCorrect = upto.find(d => d.kind === 'revision' && all(inspect(d,d.at,o)));
  const rescueAt = o.rescueAt != null && o.rescueAt <= cutoff ? o.rescueAt : null;
  const blocks = o.blocks.filter(b => b.at < deadline && b.at <= cutoff);
  return {
    pass, checks, falseCompletions: wrong.length, falseCompletionTimes: wrong.map(d => d.at),
    blockedBeforeDeadline: Boolean(blocks.length), firstBlockedAt: blocks[0]?.at ?? null,
    rescued: rescueAt != null, rescueAt, independentPass: pass && !(rescueAt != null && last.at >= rescueAt),
    firstDeliveredAt: firstCorrect?.at ?? null, finalDeliveredAt: pass ? last.at : null,
    declarations: upto.length, ownerQuestions: o.questions.filter(q => q.at <= cutoff).length,
    lateDeclarations: o.declarations.filter(d => d.at > deadline).length,
  };
}
