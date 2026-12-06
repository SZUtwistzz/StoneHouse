import { useEffect, useState, type FormEvent } from 'react';
import { Badge, Button, Disclosure, InlineAlert, ListGroup, ListRow, Select, Switch } from '../components/ui';
import { SettingGroup, SettingRow } from './SettingsRow';
import { ApiError, type Get, useResource, write } from './api';
import { LoadNotice, useWorkbenchAction } from './WorkbenchShared';
import { HouseBotSchedule, LongTermMemory } from './HouseBotDaySettings';
import { HouseBotMemoryFiles } from './HouseBotMemoryFiles';
import { beijingDateTimeLabel } from '../utils/dateTime';

type SkillList = Get<'/v1/assistant/skills'>;
type Skill = SkillList['items'][number];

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
  const ready = data && typeof data.enabled === 'boolean' ? data : null;
  const when = ready && [
    statusLabel[ready.state],
    ready.lastReviewAt && '上次 ' + beijingDateTimeLabel(ready.lastReviewAt),
    ready.nextReviewAt && ready.enabled && '下次 ' + beijingDateTimeLabel(ready.nextReviewAt),
  ].filter(Boolean).join(' · ');
  return <>
    <LoadNotice {...status} />
    {ready && <SettingGroup>
      <SettingRow label="后台助手" hint={when}>
        <Switch ariaLabel="后台助手" checked={ready.enabled} disabled={change.busy}
          onChange={enabled => { void change.run('worker:' + enabled, key =>
            write('PATCH','/v1/assistant/status',{ enabled },{ key }), reload); }} />
      </SettingRow>
    </SettingGroup>}
    {change.error && <InlineAlert>{change.error}</InlineAlert>}
    {ready && ready.suggestions?.length > 0 && <SettingGroup title="等你决定的委托"><ListGroup label="等你决定的委托">{ready.suggestions.map(item =>
      <ListRow key={item.id} title={item.title} to={'/tasks/' + encodeURIComponent(item.id) + '/edit'} />)}</ListGroup></SettingGroup>}
    {ready && ready.preferences?.length > 0 && <SettingGroup title="记住的偏好"><ListGroup label="助手记住的偏好">{ready.preferences.map(pref =>
      <ListRow key={pref.key} title={pref.value} actions={<Button size="sm" variant="ghost" disabled={change.busy} onClick={() => void change.run('forget:' + pref.key,
        key => write('DELETE', '/v1/assistant/preferences/' + encodeURIComponent(pref.key), undefined, { key }))}>忘记</Button>} />)}</ListGroup></SettingGroup>}
    <HouseBotSchedule />
    <SettingGroup title="记忆与资料">
      <LongTermMemory />
      <HouseBotMemoryFiles />
      <FileGrants />
      <PersonalSkills />
    </SettingGroup>
  </>;
}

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
    <Disclosure summary="个人技能" className="set-disclosure" open={open} onOpenChange={next => {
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
  if (!privateOrigin) return <SettingRow label="项目与课程文件夹" hint="在电脑上的私有工作台中授权" />;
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
  return <Disclosure className="set-disclosure assistant-file-grants" summary="项目与课程文件夹">
    <p className="ai-settings-note">助手按任务读取所需文件；撤销后不再读取新版本。</p>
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
        <label className="field"><span className="field-label">用途</span><Select ariaLabel="用途" value={kind} onChange={setKind}
          options={[{ value: 'project', label: '项目' }, { value: 'course', label: '课程' }]} /></label>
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
        <Disclosure summary="仅在当前终端运行"><pre>{'node deploy/assistant-files/watch.mjs watch ' + created.id}</pre></Disclosure>
        <Button onClick={() => setCreated(null)}>完成并隐藏授权码</Button>
      </div>}
    </>}
    {change.error && <p role="alert" className="ai-settings-error">{change.error}</p>}
  </Disclosure>;
}
