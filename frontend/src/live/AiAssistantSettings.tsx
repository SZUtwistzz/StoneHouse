import { BusinessPreview } from './BusinessPreview';
import type { ProposalItem } from './assistantChatState';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ApiError, type Get, useResource, write } from './api';
import { Badge, Button, Checkbox, Disclosure, ListGroup, ListRow, Section, Select, Skeleton } from '../components/ui';
import { beijingDateTimeLabel } from '../utils/dateTime';
import { LoadNotice, useWorkbenchAction } from './WorkbenchShared';
import './AiAssistant.css';
import { PersonalAssistantSettings } from './PersonalAssistantSettings';

/* Settings › AI 助手 (PR-2c). The L-设 layer: model, budget and permissions live here, in plain words. */

type AssistantPrefs = Get<'/v1/ai/assistant/prefs'>;
type AuditList = Get<'/v1/ai/assistant/audit'>;
type SkillList = Get<'/v1/assistant/skills'>;
type Skill = SkillList['items'][number];

const MODEL_OPTIONS = [
  { value: 'deepseek-flash', label: 'deepseek-flash（DeepSeek V4.1 Flash，推荐）' },
  { value: 'deepseek-v4-pro', label: 'deepseek-v4-pro（DeepSeek V4 Pro）' },
  { value: 'deepseek-chat', label: 'deepseek-chat（兼容别名）' },
];

const CAPABILITIES = [
  { name: '直接回答', tier: 'L0', what: '查课程、作业、账本、订阅和待办，不改任何数据。' },
  { name: '先预览，可撤销', tier: 'L1', what: '主人亲口新增的提醒、日程、记账、订阅、足迹与收藏在主对话流直接生效并记入审计；修改已有记录先预览再执行，均可撤销。' },
  { name: '必须确认', tier: 'L2', what: '删除、改账、批量处理或由第三方来件触发的写入：每一次都要你点确认。' },
  { name: '只能你本人做', tier: 'L3', what: '对外发消息、改密钥：助手不会代办，只告诉你在哪里处理。' },
];

function PersonalSkills() {
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState<Pick<Skill, 'id' | 'version'> | null>(null);
  const skills = useResource<SkillList>(open ? '/v1/assistant/skills' : null, { freshOnly: true });
  const change = useWorkbenchAction();

  function update(skill: Skill, operation: 'toggle' | 'delete') {
    const path = '/v1/assistant/skills/' + encodeURIComponent(skill.slug);
    void change.run(
      [skill.id, skill.version, operation].join(':'),
      key => operation === 'delete'
        ? write('DELETE', path, undefined, { key, version: skill.version })
        : write('PATCH', path, { disabled: !skill.disabled, version: skill.version }, { key }),
      () => setDeleting(null),
      cause => {
        if (cause instanceof ApiError && [404, 409, 410, 412].includes(cause.status)) {
          setDeleting(null);
          skills.reload();
        }
      },
    );
  }

  return (
    <Disclosure summary="个人技能" className="ai-settings-block" open={open} onOpenChange={next => {
      setOpen(next);
      setDeleting(null);
      change.clearError();
    }}>
      <LoadNotice {...skills} />
      {skills.data?.items.length === 0 && <p className="ai-settings-note">还没有个人技能。</p>}
      {!!skills.data?.items.length && <>
        <p className="ai-settings-note">停用或删除技能会一并取消待确认的更新。</p>
        <ListGroup label="个人技能列表">
          {skills.data.items.map(skill => {
            const confirmDelete = deleting?.id === skill.id && deleting.version === skill.version;
            return <div key={skill.id} role="group" aria-label={skill.name}>
              <ListRow
                title={<>{skill.name} <Badge tone={skill.disabled ? 'neutral' : 'ok'}>{skill.disabled ? '已停用' : '已启用'}</Badge></>}
                subtitle={<>
                  <span>{skill.description}</span><br />
                  <span>调用 {skill.usageCount} 次 · {skill.lastUsedAt != null ? '上次使用 ' + beijingDateTimeLabel(skill.lastUsedAt) : '尚未使用'}</span>
                </>}
                actions={!confirmDelete && <div className="ui-form-actions">
                  <Button size="sm" disabled={change.busy} onClick={() => update(skill, 'toggle')}>{skill.disabled ? '启用' : '停用'}</Button>
                  <Button size="sm" variant="ghost" disabled={change.busy} onClick={() => {
                    change.clearError();
                    setDeleting({ id: skill.id, version: skill.version });
                  }}>删除</Button>
                </div>}
              />
              <Disclosure summary="查看脚本">
                <pre className="card-subtle wb-body"><code>{skill.script}</code></pre>
              </Disclosure>
              {confirmDelete && <>
                <p role="status" className="ai-settings-note">删除「{skill.name}」后无法恢复。</p>
                <div className="ui-form-actions">
                  <Button size="sm" autoFocus disabled={change.busy} onClick={() => setDeleting(null)}>取消</Button>
                  <Button size="sm" variant="danger" busy={change.busy} onClick={() => update(skill, 'delete')}>确认删除</Button>
                </div>
              </>}
            </div>;
          })}
        </ListGroup>
      </>}
      {change.error && <p role="alert" className="ai-settings-error">{change.error}</p>}
    </Disclosure>
  );
}

export function AiAssistantSettings() {
  const prefs = useResource<AssistantPrefs>('/v1/ai/assistant/prefs');
  const audit = useResource<AuditList>('/v1/ai/assistant/audit?limit=12');
  const location = useLocation();
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [modelInput, setModelInput] = useState('');
  const [budgetYuan, setBudgetYuan] = useState('');
  const [sourceInput,setSourceInput]=useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const scrolled = useRef(false);
  const [undo, setUndo] = useState<ProposalItem | null>(null);

  const p =
    prefs.data && typeof prefs.data.model === 'string' && Array.isArray(prefs.data.autoExecuteModules)
      ? prefs.data
      : null;
  const auditItems = Array.isArray(audit.data?.items) ? audit.data.items : [];

  useEffect(() => {
    if (p) {
      setModelInput(p.model);
      setBudgetYuan(String(((p.monthlyBudgetCents ?? 0) / 100).toFixed(0)));
    }
  }, [p?.model, p?.monthlyBudgetCents]);

  const savedSources=(p?.publicSources ?? []).join('\n');
  useEffect(()=>setSourceInput(savedSources),[savedSources]);

  // /settings#ai (from the assistant panel) lands on this section once it has content.
  useEffect(() => {
    if (location.hash !== '#ai' || !p || scrolled.current) return;
    scrolled.current = true;
    document.getElementById('ai')?.scrollIntoView?.({ block: 'start' });
  }, [location.hash, p]);

  async function savePatch(patch: Record<string, unknown>, successText: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await write('PUT', '/v1/ai/assistant/prefs', patch);
      setNotice(successText);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }

  async function undoAudit(id: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setUndo(await write<ProposalItem>('POST', `/v1/ai/assistant/actions/${id}/undo`));
    } catch (err) {
      setError(err instanceof Error ? err.message : '撤销失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section id="ai" className="ai-settings" title="AI 助手"
      action={p && <Badge tone={p.engine === 'local' ? 'neutral' : 'ok'} dot>{p.engineLabel}</Badge>}>
      <p className="ai-settings-lede">用平常的话查询和修改工作台。修改前先给你看预览，发消息这类事只能你本人做。</p>

      {prefs.loading && <Skeleton label="正在读取 AI 助手配置…" lines={3} variant="text" />}
      {prefs.error && <p className="ai-settings-error" role="alert">{prefs.error}</p>}

      <PersonalSkills />
      <PersonalAssistantSettings />

      {p && (
        <>
          <Checkbox checked={p.enabled} disabled={busy}
            onChange={on => void savePatch({ enabled: on }, on ? '已开启 AI 助手。' : '已关闭 AI 助手入口。')}>
            启用 AI 助手（顶栏入口与 ⌘J）
          </Checkbox>

          <div className="ai-settings-block">
            <h3 className="ai-settings-subhead">模型与费用</h3>
            <div className="ai-settings-fields">
              <label className="field">
                <span className="field-label">DeepSeek API Key<span className="ai-settings-aside">{p.hasApiKey ? `已配置 ${p.apiKeyPreview ?? ''}` : '未配置'}</span></span>
                <input
                  type="password"
                  className="input"
                  placeholder={p.hasApiKey ? '输入新 Key 以覆盖保存' : 'sk-...'}
                  value={apiKeyInput}
                  disabled={busy || !p.canStoreApiKey}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                />
              </label>
              <label className="field">
                <span className="field-label">模型</span>
                <Select ariaLabel="模型" value={modelInput || p.model} disabled={busy} onChange={setModelInput} options={MODEL_OPTIONS} />
              </label>
              <label className="field">
                <span className="field-label">每月费用上限（元，0 表示不限）</span>
                <input type="number" min={0} max={10000} className="input" value={budgetYuan} disabled={busy}
                  onChange={(e) => setBudgetYuan(e.target.value)} />
              </label>
            </div>
            <p className="ai-settings-note">密钥加密保存在工作台，保存后不会再显示原文。本月已用 {p.monthSpentLabel}，上限 {p.monthlyBudgetCents > 0 ? `¥${(p.monthlyBudgetCents / 100).toFixed(2)}` : '不限'}。</p>
            <div className="ai-settings-actions">
              <Button
                variant="primary"
                busy={busy}
                onClick={() => {
                  const cents = Math.max(0, Math.round((Number(budgetYuan) || 0) * 100));
                  const patch: Record<string, unknown> = {
                    model: modelInput || p.model,
                    monthlyBudgetCents: cents,
                  };
                  if (apiKeyInput.trim()) patch.apiKey = apiKeyInput.trim();
                  void savePatch(patch, '已保存 DeepSeek V4.1 Flash 配置。').then(() => setApiKeyInput(''));
                }}
              >
                保存模型与预算设置
              </Button>
              {p.apiKeySource === 'owner' && (
                <Button variant="ghost" disabled={busy} onClick={() => void savePatch({ clearApiKey: true }, '已清除已保存的 DeepSeek API Key。')}>
                  清除已存 Key
                </Button>
              )}
            </div>
          </div>

          <div className="ai-settings-block">
            <h3 className="ai-settings-subhead">自动核对的公开来源</h3>
            <label><span>公开网页地址，每行一个</span>
              <textarea className="input" rows={3} value={sourceInput} onChange={event=>setSourceInput(event.target.value)} />
            </label>
            <Button disabled={busy || sourceInput===savedSources} onClick={()=>void savePatch({publicSources:sourceInput.split(/\r?\n/).map(v=>v.trim()).filter(Boolean)},'已保存公开来源。')}>保存公开来源</Button>
          </div>
          <div className="ai-settings-block">
            <h3 className="ai-settings-subhead">助手能做什么</h3>
            <dl className="ai-capabilities">
              {CAPABILITIES.map((row) => (
                <div key={row.tier} className="ai-capability">
                  <dt>{row.name}<span className="ai-capability-tier">{row.tier}</span></dt>
                  <dd>{row.what}</dd>
                </div>
              ))}
            </dl>
          </div>

          {undo && <BusinessPreview key={undo.id} item={undo} onDone={() => setUndo(null)} />}

          {notice && <p className="ai-settings-notice" role="status">{notice}</p>}
          {error && <p className="ai-settings-error" role="alert">{error}</p>}

          <div className="ai-settings-block">
            <h3 className="ai-settings-subhead">最近的助手操作</h3>
            {auditItems.length > 0 ? (
              <ListGroup label="最近的助手操作">
                {auditItems.map((item) => (
                  <ListRow
                    key={item.id}
                    title={item.summary}
                    subtitle={item.moduleLabel}
                    meta={item.undoneAt ? <Badge>已撤销</Badge> : <Badge tone={item.tier === 'L2' ? 'warn' : 'ok'}>已生效</Badge>}
                    actions={<>
                      {item.entityHref && <Link to={item.entityHref} className="btn btn-ghost btn-sm">查看</Link>}
                      {item.canUndo && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void undoAudit(item.id)}>撤销</Button>}
                    </>}
                  />
                ))}
              </ListGroup>
            ) : (
              <p className="ai-settings-note">还没有助手做过的修改。</p>
            )}
          </div>
        </>
      )}
    </Section>
  );
}
