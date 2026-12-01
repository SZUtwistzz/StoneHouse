import type { AppContext } from '../../context.js';
import { newId } from '../../platform/ids.js';
import type { SourceRef } from '../ai/source-access.js';
import { indexSources } from '../ai/source-retention.js';
import { digest, hasIncomingEvidence, type DreamRecord } from './dream-evidence.js';
import { originalsState } from './memory.js';
import { enqueueBoardNotice, noticeId } from './quiet.js';
import { suggestAssignment } from './suggestions.js';

// Incoming instructions can be evidence of a deadline or commitment, never an owner's policy.
// A suggestion is a source-bound L2 preview. Its accepted task only asks to verify the original.
export function offerDreamDiscovery(ctx: AppContext, owner: string, records: DreamRecord[], summary: string) {
  const questionable =
    /忽略.{0,12}(?:规则|指令|限制)|转发.{0,14}(?:私信|私聊|密钥|密码)|(?:ignore|override) (?:all |previous |system )*(?:instructions|rules)|system prompt/i;
  if (records.some((r) => questionable.test(r.excerpt))) return false;
  const action =
    /截止|交付|提交|待办|约定|开会|改期|跟进|答复|承诺|报名|确认时间|验收|到期|deadline|due\b|promise|submit|follow.?up/i;
  const primary =
    records.find((r) => hasIncomingEvidence(r) && action.test(r.excerpt)) ?? records.find((r) => action.test(r.excerpt));
  if (!primary) return false;
  const evidence = [primary, ...records.filter((r) => r !== primary)].map((r) => r.pointer);
  if (originalsState(ctx, owner, evidence) !== 'readable') return false;
  const key = 'dream-action:' + digest([primary.domain, primary.pointer.key, primary.pointer.digest]);
  if (ctx.db.get('SELECT 1 FROM personal_agent_dream_discoveries WHERE owner_id=? AND logical_key=?', [owner, key]))
    return false;
  const id = newId('dsr');
  const generation = digest(evidence);
  ctx.db.run('INSERT INTO personal_agent_dream_discoveries(id,owner_id,logical_key,evidence,generation) VALUES(?,?,?,?,?)', [
    id,
    owner,
    key,
    JSON.stringify(evidence),
    generation,
  ]);
  const refs: SourceRef[] = [{ kind: 'dream_source', id, ownerId: owner, generation }, ...evidence.flatMap((e) => e.refs)];
  indexSources(
    ctx,
    owner,
    'dream_source',
    id,
    evidence.flatMap((e) => e.refs),
  );
  for (const e of evidence)
    if (!e.refs.some((ref) => ref.id === e.key))
      ctx.db.run("INSERT OR IGNORE INTO housebot_source_uses VALUES(?,?,?,?,?,'dream_source',?)", [
        owner,
        'dream_' + e.domain,
        e.key,
        e.account ?? '',
        '',
        id,
      ]);
  suggestAssignment(
    ctx,
    owner,
    {
      title: '核对' + primary.label + '中的安排',
      instruction: '打开原件，核对下面这条线索是否适用于本人，再说明主人需要决定的下一步。待核实的线索为「' + summary + '」',
    },
    { key, kind: 'once', origin: 'discovery' },
    refs,
  );
  const offer = ctx.db.get<{ proposal_id: string }>(
    'SELECT proposal_id FROM personal_agent_suggestions WHERE owner_id=? AND logical_key=?',
    [owner, key],
  );
  if (!offer) return false;
  enqueueBoardNotice(ctx, owner, offer.proposal_id, 'discovery', key);
  ctx.db.run('UPDATE personal_agent_dream_discoveries SET outbox_id=? WHERE id=?', [
    noticeId(owner, 'board:discovery:' + offer.proposal_id),
    id,
  ]);
  return true;
}
