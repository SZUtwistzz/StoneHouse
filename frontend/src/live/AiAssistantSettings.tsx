import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { type Get, useResource, write } from './api';
import { Badge, Button, ListGroup, ListRow, Section, Skeleton } from '../components/ui';
import './AiAssistant.css';
import { PersonalAssistantSettings } from './PersonalAssistantSettings';

/* Settings › HouseBot (PR-2c). The L-设 layer: model, budget and permissions live here, in plain words. */

type AssistantPrefs = Get<'/v1/ai/assistant/prefs'>;
type AuditList = Get<'/v1/ai/assistant/audit'>;

export const L1_MODULE_OPTIONS: Array<{ key: 'tasks' | 'ledger' | 'subscriptions' | 'inbox' | 'life' | 'collections'; label: string; desc: string }> = [
  { key: 'tasks', label: '待办', desc: '新建、改期、标记完成' },
  { key: 'ledger', label: '记账', desc: '新增支出/收入记录' },
  { key: 'subscriptions', label: '订阅提醒', desc: '修改续费提前提醒天数' },
  { key: 'inbox', label: '收件箱单条分拣', desc: '单条标已处理/延后/转待办' },
  { key: 'life', label: '足迹与日记草稿', desc: '记录足迹、起草日记' },
  { key: 'collections', label: '收藏整理', desc: '调整分类与个人备注' },
];

const CAPABILITIES = [
  { name: '直接回答', tier: 'L0', what: '查课程、作业、账本、订阅和待办，不改任何数据。' },
  { name: '先预览，可撤销', tier: 'L1', what: '记一笔、建待办这类单条修改：先给你看改动，确认后执行，之后还能撤销。' },
  { name: '必须确认', tier: 'L2', what: '删除、改账和批量处理：每一次都要你点确认。' },
  { name: '只能你本人做', tier: 'L3', what: '对外发消息、改密钥：助手不会代办，只告诉你在哪里处理。' },
];

export function AiAssistantSettings() {
  const prefs = useResource<AssistantPrefs>('/v1/ai/assistant/prefs');
  const audit = useResource<AuditList>('/v1/ai/assistant/audit?limit=12');
  const location = useLocation();
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [modelInput, setModelInput] = useState('');
  const [budgetYuan, setBudgetYuan] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const scrolled = useRef(false);
  const autoDescId = useId();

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
      await write('POST', `/v1/ai/assistant/actions/${id}/undo`);
      setNotice('已撤销该条 AI 操作。');
    } catch (err) {
      setError(err instanceof Error ? err.message : '撤销失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section id="ai" className="ai-settings" title="HouseBot"
      action={p && <Badge tone={p.engine === 'local' ? 'neutral' : 'ok'} dot>{p.engineLabel}</Badge>}>
      <p className="ai-settings-lede">用平常的话查询和修改工作台。修改前先给你看预览，发消息这类事只能你本人做。</p>

      {prefs.loading && <Skeleton label="正在读取 HouseBot 配置…" lines={3} variant="text" />}
      {prefs.error && <p className="ai-settings-error" role="alert">{prefs.error}</p>}

      <PersonalAssistantSettings />

      {p && (
        <>
          <label className="ai-settings-toggle">
            <input
              type="checkbox"
              checked={p.enabled}
              disabled={busy}
              onChange={(e) => void savePatch({ enabled: e.target.checked }, e.target.checked ? '已开启 HouseBot 对话。' : '已关闭 HouseBot 对话。')}
            />
            <span>启用 HouseBot 对话</span>
          </label>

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
                <select className="input" value={modelInput || p.model} disabled={busy} onChange={(e) => setModelInput(e.target.value)}>
                  <option value="deepseek-flash">deepseek-flash（DeepSeek V4.1 Flash，推荐）</option>
                  <option value="deepseek-v4-pro">deepseek-v4-pro（DeepSeek V4 Pro）</option>
                  <option value="deepseek-chat">deepseek-chat（兼容别名）</option>
                </select>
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

          <div className="ai-settings-block">
            <h3 className="ai-settings-subhead">不用确认、直接执行的模块</h3>
            <p className="ai-settings-note" id={autoDescId}>勾选的模块里，单条可撤销的修改会直接执行，并留下「撤销」入口。删除、改账和批量处理始终要你确认。默认都不勾选。</p>
            <div className="ai-settings-checks" role="group" aria-describedby={autoDescId}>
              {L1_MODULE_OPTIONS.map((opt) => {
                const checked = p.autoExecuteModules.includes(opt.key);
                return (
                  <div key={opt.key} className="ai-settings-check">
                    <label>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={busy}
                        onChange={(e) => {
                          const next = e.target.checked
                            ? [...p.autoExecuteModules, opt.key]
                            : p.autoExecuteModules.filter((k) => k !== opt.key);
                          void savePatch({ autoExecuteModules: next }, `已更新「${opt.label}」自动执行权限。`);
                        }}
                      />
                      <span>{opt.label}</span>
                    </label>
                    <small>{opt.desc}</small>
                  </div>
                );
              })}
            </div>
          </div>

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
