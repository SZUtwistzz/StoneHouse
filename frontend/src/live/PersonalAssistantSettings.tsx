import { useEffect, useState, type FormEvent } from 'react';
import { Badge, Button, ListGroup, ListRow } from '../components/ui';
import { type Get, useResource, write } from './api';
import { LoadNotice, useWorkbenchAction } from './WorkbenchShared';
import { HouseBotDaySettings } from './HouseBotDaySettings';
import { beijingDateTimeLabel } from '../utils/dateTime';

const statusLabel = {
  ready: '可处理委托', paused: '已暂停', unconfigured: '请先配置模型', budget: '已到本月预算上限', retrying: '等待重试', needs_attention: '请检查配置后重新启用',
};

export function PersonalAssistantSettings() {
  const status = useResource<Get<'/v1/assistant/status'>>('/v1/assistant/status');
  const change = useWorkbenchAction();
  const data = status.data;
  const reload = status.reload;
  useEffect(() => {
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') reload(); },30_000);
    return () => window.clearInterval(timer);
  }, [reload]);
  return <div className="ai-settings-block">
    <h3 className="ai-settings-subhead">后台助手</h3>
    <LoadNotice {...status} />
    {data && typeof data.enabled === 'boolean' && <>
      <label className="ai-settings-toggle"><input type="checkbox" checked={data.enabled} disabled={change.busy}
        onChange={e => { const enabled = e.target.checked; void change.run('worker:' + enabled, key =>
          write('PATCH','/v1/assistant/status',{ enabled },{ key })); }} /><span>持续查看工作台并处理委托</span></label>
      <p className="ai-settings-note">后台助手与对话共用模型和本月预算。它会参考你访问的工作区和重复出现的习惯，长期委托建议由你决定是否接受。模型只使用与委托相关的材料片段。</p>
      <p><Badge>{statusLabel[data.state]}</Badge></p>
      {data.lastWorkerAt && <p className="ai-settings-note">上次运行 · {beijingDateTimeLabel(data.lastWorkerAt)}</p>}
      {data.lastReviewAt && <p className="ai-settings-note">上次查看工作台 · {beijingDateTimeLabel(data.lastReviewAt)}</p>}
      {data.nextReviewAt && data.enabled && <p className="ai-settings-note">下次查看工作台 · {beijingDateTimeLabel(data.nextReviewAt)}</p>}
      {data.suggestions?.length > 0 && <><h4>等你决定的委托</h4><ListGroup label="等你决定的委托">{data.suggestions.map(item =>
        <ListRow key={item.id} title={item.title} to={'/tasks/' + encodeURIComponent(item.id) + '/edit'} />)}</ListGroup></>}
      {data.preferences?.length > 0 && <><h4>助手记住的偏好</h4><ListGroup label="助手记住的偏好">{data.preferences.map(pref =>
        <ListRow key={pref.key} title={pref.value} actions={<Button size="sm" disabled={change.busy} onClick={() => void change.run('forget:' + pref.key,
          key => write('DELETE', '/v1/assistant/preferences/' + encodeURIComponent(pref.key), undefined, { key }))}>忘记</Button>} />)}</ListGroup></>}
      {change.error && <p role="alert" className="ai-settings-error">{change.error}</p>}
    </>}
    <HouseBotDaySettings />
    <FileGrants />
  </div>;
}

function FileGrants() {
  const privateOrigin = window.location.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(window.location.hostname);
  const grants = useResource<Get<'/v1/assistant/file-grants'>>(privateOrigin ? '/v1/assistant/file-grants' : null);
  const change = useWorkbenchAction();
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<'project' | 'course'>('project');
  const [created, setCreated] = useState<{ id: string; token?: string | null } | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  useEffect(() => {
    const clear = () => setCreated(null);
    window.addEventListener('stonehouse-session-expired', clear);
    return () => window.removeEventListener('stonehouse-session-expired', clear);
  }, []);
  if (!privateOrigin) return <p className="ai-settings-note">在电脑上的私有工作台设置中授权项目或课程文件夹。</p>;
  const origin = window.location.origin;
  const commandPrefix = origin === 'http://localhost:5175' ? '' : /Win/i.test(navigator.platform)
    ? `$env:STONEHOUSE_ASSISTANT_ORIGIN='${origin}'\n` : `STONEHOUSE_ASSISTANT_ORIGIN='${origin}' `;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!label.trim()) return;
    const body = { label: label.trim(), kind };
    void change.run(JSON.stringify(body), key => write<{id: string; token?: string | null}>('POST',
      '/v1/assistant/file-grants', body, { key }), result => {
      setCreated(result); setLabel(''); setCopied(false); setCopyError(false);
    });
  };
  return <details className="assistant-file-grants"><summary>项目与课程文件夹</summary>
    <p className="ai-settings-note">在自己的电脑上选择文件夹并持续跟踪更新。助手按任务读取所需文件，取用的版本保存在工作台，可供后续委托复用。撤销授权后停止读取新版本。</p>
    <LoadNotice {...grants} />
    {Array.isArray(grants.data?.items) && <>
      <ListGroup label="已授权的文件夹">{grants.data.items.map(grant => <ListRow key={grant.id} title={grant.label}
        subtitle={(grant.kind === 'course' ? '课程' : '项目') + ' · ' + (grant.revoked ? '已撤销' : grant.lastSeenAt
          ? '上次连接 ' + beijingDateTimeLabel(grant.lastSeenAt) : '等待电脑连接')}
        actions={!grant.revoked && <Button size="sm" disabled={change.busy} onClick={() => void change.run('revoke:' + grant.id,
          key => write('DELETE','/v1/assistant/file-grants/' + encodeURIComponent(grant.id), undefined, { key }),
          () => { if (created?.id === grant.id) setCreated(null); })}>撤销授权</Button>} />)}</ListGroup>
      <form onSubmit={submit} className="ai-settings-fields">
        <label className="field"><span className="field-label">文件夹名称</span><input className="input" value={label} maxLength={100} required
          onChange={e => setLabel(e.target.value)} /></label>
        <label className="field"><span className="field-label">用途</span><select className="input" value={kind} onChange={e => setKind(e.target.value as typeof kind)}>
          <option value="project">项目</option><option value="course">课程</option></select></label>
        <div className="ai-settings-actions"><Button type="submit" disabled={!label.trim() || !!created} busy={change.busy}>授权文件夹</Button></div>
      </form>
      {created && !created.token && <p role="status">此次授权已创建。授权码只在首次创建时显示，请撤销该授权后重新创建。<Button onClick={() => setCreated(null)}>关闭</Button></p>}
      {created?.token && <div className="ai-settings-block"><p>在电脑上打开 Stone House 仓库，用实际文件夹路径替换下方的「文件夹路径」。首次连接时按提示粘贴授权码。</p>
        <pre>{commandPrefix + 'node deploy/assistant-files/watch.mjs authorize ' + created.id + ' "文件夹路径"'}</pre>
        <label className="field"><span className="field-label">一次性授权码</span><input type="password" className="input" value={created.token} readOnly autoComplete="off" /></label>
          <Button onClick={async () => { try { await navigator.clipboard.writeText(created.token!); setCopied(true); } catch { setCopyError(true); } }}>
            {copied ? '已复制授权码' : '复制授权码'}</Button>
          {copyError && <p role="status">请在授权码框中选择全部并复制。</p>}
        <p>在 macOS 或 Windows 安装登录时自动启动的文件监听</p><pre>{'node deploy/assistant-files/watch.mjs install ' + created.id}</pre>
        <details><summary>仅在当前终端运行</summary><pre>{'node deploy/assistant-files/watch.mjs watch ' + created.id}</pre></details>
        <Button onClick={() => setCreated(null)}>完成并隐藏授权码</Button>
      </div>}
    </>}
    {change.error && <p role="alert" className="ai-settings-error">{change.error}</p>}
  </details>;
}
