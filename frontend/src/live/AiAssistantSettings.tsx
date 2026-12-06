import { BusinessPreview } from './BusinessPreview';
import type { ProposalItem } from './assistantChatState';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { type Get, useResource, write } from './api';
import { Badge, Button, InlineAlert, ListGroup, ListRow, Select, Skeleton, Switch } from '../components/ui';
import { SettingGroup, SettingRow } from './SettingsRow';
import './AiAssistant.css';

/* Settings › AI 助手 (PR-2c). The L-设 layer: model, budget and permissions live here, in plain words. */

type AssistantPrefs = Get<'/v1/ai/assistant/prefs'>;
type AuditList = Get<'/v1/ai/assistant/audit'>;

const MODEL_OPTIONS = [
  { value: 'deepseek-flash', label: 'DeepSeek V4.1 Flash' },
  { value: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' },
  { value: 'deepseek-chat', label: 'deepseek-chat' },
];

const CAPABILITIES = [
  { name: '直接回答', tier: 'L0', what: '只查询，不改数据' },
  { name: '直接生效', tier: 'L1', what: '你亲口新增的记录；改已有记录先预览，均可撤销' },
  { name: '每次确认', tier: 'L2', what: '删除、改账、批量处理、来件触发的修改' },
  { name: '只能你本人', tier: 'L3', what: '对外发消息、改密钥' },
];

export function AiAssistantSettings() {
  const prefs = useResource<AssistantPrefs>('/v1/ai/assistant/prefs');
  const audit = useResource<AuditList>('/v1/ai/assistant/audit?limit=12');
  const [keyDraft, setKeyDraft] = useState<string | null>(null);
  const [budgetYuan, setBudgetYuan] = useState('');
  const [sourceInput, setSourceInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [undo, setUndo] = useState<ProposalItem | null>(null);

  const p =
    prefs.data && typeof prefs.data.model === 'string' && Array.isArray(prefs.data.autoExecuteModules)
      ? prefs.data
      : null;
  const auditItems = Array.isArray(audit.data?.items) ? audit.data.items : [];
  const savedBudget = p ? String(Math.round((p.monthlyBudgetCents ?? 0) / 100)) : '';
  useEffect(() => setBudgetYuan(savedBudget), [savedBudget]);
  const savedSources = (p?.publicSources ?? []).join('\n');
  useEffect(() => setSourceInput(savedSources), [savedSources]);

  async function savePatch(patch: Record<string, unknown>) {
    if (busy) return false;
    setBusy(true);
    setError('');
    try {
      await write('PUT', '/v1/ai/assistant/prefs', patch);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
      return false;
    } finally {
      setBusy(false);
    }
  }

  function saveBudget() {
    if (!p || budgetYuan === savedBudget) return;
    void savePatch({ monthlyBudgetCents: Math.max(0, Math.round((Number(budgetYuan) || 0) * 100)) });
  }

  async function undoAudit(id: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      setUndo(await write<ProposalItem>('POST', `/v1/ai/assistant/actions/${id}/undo`));
    } catch (err) {
      setError(err instanceof Error ? err.message : '撤销失败');
    } finally {
      setBusy(false);
    }
  }

  if (prefs.loading) return <Skeleton label="正在读取 AI 助手配置…" lines={3} variant="text" />;
  if (prefs.error) return <InlineAlert onRetry={prefs.reload}>{prefs.error}</InlineAlert>;
  if (!p) return null;
  return (
    <>
      {error && <InlineAlert>{error}</InlineAlert>}
      <SettingGroup>
        <SettingRow label="启用 AI 助手">
          <Switch ariaLabel="启用 AI 助手" checked={p.enabled} disabled={busy} onChange={enabled => void savePatch({ enabled })} />
        </SettingRow>
        <SettingRow label="模型" hint={p.engine === 'local' ? p.engineLabel : undefined}>
          <Select ariaLabel="模型" value={p.model} disabled={busy} options={MODEL_OPTIONS}
            onChange={model => void savePatch({ model })} />
        </SettingRow>
        <SettingRow label="DeepSeek API Key" hint={p.hasApiKey ? `已保存 ${p.apiKeyPreview ?? ''}` : '未配置'}>
          {keyDraft === null ? <>
            {p.apiKeySource === 'owner' && <Button size="sm" variant="ghost" disabled={busy}
              onClick={() => void savePatch({ clearApiKey: true })}>清除</Button>}
            <Button size="sm" disabled={busy || !p.canStoreApiKey} onClick={() => setKeyDraft('')}>{p.hasApiKey ? '更换' : '填写'}</Button>
          </> : <form className="set-inline-form" onSubmit={event => {
            event.preventDefault();
            if (keyDraft.trim()) void savePatch({ apiKey: keyDraft.trim() }).then(ok => { if (ok) setKeyDraft(null); });
          }}>
            <input type="password" className="input" aria-label="DeepSeek API Key" placeholder="sk-..." autoFocus autoComplete="off"
              value={keyDraft} disabled={busy} onChange={event => setKeyDraft(event.target.value)}
              onKeyDown={event => { if (event.key === 'Escape') setKeyDraft(null); }} />
            <Button size="sm" type="button" variant="ghost" onClick={() => setKeyDraft(null)}>取消</Button>
            <Button size="sm" type="submit" variant="primary" disabled={!keyDraft.trim()} busy={busy}>保存</Button>
          </form>}
        </SettingRow>
        <SettingRow label="每月上限" hint={`本月已用 ${p.monthSpentLabel} · 0 表示不限`}>
          <label className="set-number">
            <span aria-hidden="true">¥</span>
            <input type="number" min={0} max={10000} inputMode="numeric" className="input" aria-label="每月费用上限（元）"
              value={budgetYuan} disabled={busy} onChange={event => setBudgetYuan(event.target.value)} onBlur={saveBudget}
              onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) saveBudget(); }} />
          </label>
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="权限">
        {CAPABILITIES.map(row => <SettingRow key={row.tier} label={row.name} hint={row.what}><Badge>{row.tier}</Badge></SettingRow>)}
      </SettingGroup>

      <SettingGroup title="自动核对的公开网页">
        <div className="set-row set-row--stack">
          <textarea className="input" rows={3} aria-label="公开网页地址，每行一个" placeholder="每行一个网址" value={sourceInput}
            onChange={event => setSourceInput(event.target.value)} />
          {sourceInput !== savedSources && <div className="set-row-control">
            <Button size="sm" variant="ghost" onClick={() => setSourceInput(savedSources)}>还原</Button>
            <Button size="sm" variant="primary" busy={busy} onClick={() => void savePatch({
              publicSources: sourceInput.split(/\r?\n/).map(v => v.trim()).filter(Boolean),
            })}>保存</Button>
          </div>}
        </div>
      </SettingGroup>

      {undo && <BusinessPreview key={undo.id} item={undo} onDone={() => setUndo(null)} />}

      <SettingGroup title="最近操作">
        {auditItems.length > 0 ? (
          <ListGroup label="最近的助手操作">
            {auditItems.map((item) => (
              <ListRow
                key={item.id}
                title={item.summary}
                subtitle={item.moduleLabel}
                meta={item.undoneAt ? <Badge>已撤销</Badge> : undefined}
                actions={<>
                  {item.entityHref && <Link to={item.entityHref} className="btn btn-ghost btn-sm">查看</Link>}
                  {item.canUndo && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void undoAudit(item.id)}>撤销</Button>}
                </>}
              />
            ))}
          </ListGroup>
        ) : (
          <SettingRow label={<span className="set-value">还没有助手做过的修改</span>} />
        )}
      </SettingGroup>
    </>
  );
}
