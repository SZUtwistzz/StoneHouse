import { AskHouseBot } from '../components/assistant';
import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, ArrowUpRight, Globe, Plus } from 'lucide-react';
import { getOrderedShowcaseProjects, SHOWCASE_CATEGORY_LABEL } from '../data/showcaseProjects';
import { useLocalSimulation, useResource, write, type Get } from './api';
import { SourceBackLink, ResourceStatus, SourceLink, projectPath, useMutation, useRequestKey, type Project } from './CollectionShared';
import { Checkbox, Disclosure, EmptyState, Select, type SelectOption } from '../components/ui';

function HostedShowcaseSection() {
  const hosted = getOrderedShowcaseProjects();
  if (!hosted.length) return null;
  return (
    <section className="portfolio-hosted-section" aria-label="已托管公开作品">
      <div className="portfolio-hosted-header">
        <h2>公开托管作品</h2>
        <a className="btn btn-sm" href="/projects" target="_blank" rel="noreferrer">
          <Globe size={14} />
          <span>打开公开作品集 (/projects)</span>
        </a>
      </div>
      <div className="portfolio-hosted-grid">
        {hosted.map(project => (
          <article className="card portfolio-hosted-card" key={project.slug}>
            {project.cover && (
              <a className="portfolio-hosted-cover-link" href={project.href} target="_blank" rel="noreferrer">
                <img className="portfolio-hosted-cover" src={project.cover} alt={`${project.title} 封面`} loading="lazy" />
              </a>
            )}
            <div className="portfolio-hosted-body">
              <p className="page-subtitle">
                {[SHOWCASE_CATEGORY_LABEL[project.category], project.date, project.featured && '精选'].filter(Boolean).join(' · ')}
              </p>
              <h3>
                <a href={project.href} target="_blank" rel="noreferrer">{project.title}</a>
              </h3>
              <p>{project.summary}</p>
              <div className="collection-actions">
                <a className="btn btn-primary btn-sm" href={project.href} target="_blank" rel="noreferrer">
                  <span>打开展示页</span>
                  <ArrowUpRight size={14} />
                </a>
                {project.repoUrl && <SourceLink url={project.repoUrl}>源码仓库</SourceLink>}
              </div>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

export function LivePortfolioPage() {
  const [params, setParams] = useSearchParams();
  const preview = params.get('view') === 'preview';
  const portfolio = useResource<Get<'/v1/portfolio'>>('/v1/portfolio' + (preview ? '?view=preview' : ''));
  const change = useMutation();
  const add = <Link className="btn btn-primary" to="/portfolio/new"><Plus size={16} />添加作品集</Link>;
  const openPublic = <a className="btn" href="/projects" target="_blank" rel="noreferrer"><Globe size={15} />公开作品集</a>;
  if (portfolio.error || !portfolio.data) return <><h1 className="page-title">作品集</h1><ResourceStatus {...portfolio} /></>;
  if (portfolio.data.isEmpty && !preview) return <div className="collection-live collection-page">
    <header className="page-header">
      <h1 className="page-title">作品集</h1>
      <div className="collection-actions">{openPublic}</div>
    </header>
    <EmptyState title="还没有作品" description="把做过的项目放进来，写清楚你负责的部分和结果。" action={add} />
    <HostedShowcaseSection />
  </div>;
  const items = portfolio.data.items;
  return <div className="collection-live collection-page"><header className="page-header"><h1 className="page-title">{preview ? '作品集预览' : '作品集'}</h1>
    <div className="collection-actions">{openPublic}<button className="btn" onClick={() => setParams(preview ? {} : { view: 'preview' })}>
      {preview ? '返回管理' : '展示预览'}</button>{!preview && add}</div></header>
    <HostedShowcaseSection />
    {change.error && <p role="alert">{change.error}</p>}
    {preview && !items.length && <p>暂无可展示作品</p>}
    <div className="collection-stack portfolio-list">{items.map((project, index) => <section className="ui-surface portfolio-item" key={project.id}>
      <h2><Link to={project.href} state={{ preview }}>{project.name}</Link></h2>
      <p className="page-subtitle">{[project.groupLabel, project.role, project.pinned && '置顶', project.hidden && '已隐藏'].filter(Boolean).join(' · ')}</p>
      {project.summary && <p>{project.summary}</p>}{project.needsReview && <p>{project.needsReview.message}</p>}
      {!preview && <div className="collection-actions">{(['up', 'down'] as const).map(direction => {
        const up = direction === 'up';
        return <button className="btn btn-sm" aria-label={(up ? '上移' : '下移') + project.name} key={direction}
          disabled={change.busy || (up ? index === 0 : index === items.length - 1)} onClick={() => void change.run(async () => {
            await write('POST', projectPath(project.id) + '/move', { direction });
          })}>{up ? <ArrowUp size={15} /> : <ArrowDown size={15} />}{up ? '上移' : '下移'}</button>;
      })}</div>}
    </section>)}</div>
  </div>;
}

const GITHUB_ERROR_TEXT: Record<string, string> = {
  GITHUB_USER_NOT_FOUND: '未在 GitHub 找到该用户名，请核对后重新提交。',
  GITHUB_RATE_LIMITED: 'GitHub 暂时没响应，稍后再刷新。上次的仓库仍可查看。',
  GITHUB_TIMEOUT: 'GitHub 暂时连不上，稍后再刷新。上次的仓库仍可查看。',
  GITHUB_UNREACHABLE: '暂时连不上 GitHub，检查网络后再刷新。',
  GITHUB_UPSTREAM_ERROR: 'GitHub 出了点问题，稍后再刷新。',
  GITHUB_PARTIAL_PAGE_FAILED: '这次只读到一部分仓库，先显示上次完整的结果，稍后再刷新。',
  GITHUB_PAGINATION_LIMIT: '公开仓库太多，一次读不完，先显示上次完整的结果。',
  GITHUB_FORBIDDEN: 'GitHub 暂时不让读取，稍后再试。',
  GITHUB_INVALID_RESPONSE: 'GitHub 返回的内容读不懂，稍后再刷新。',
  AUTH_REVOKED: '无法读取该 GitHub 账号，请重新确认用户名。',
  SOURCE_UNAVAILABLE: '暂时无法同步 GitHub 公开仓库，请稍后再试。',
};

function GithubCandidates() {
  const simulation = useLocalSimulation();
  const github = useResource<Get<'/v1/portfolio/github'>>('/v1/portfolio/github');
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [notice, setNotice] = useState('');
  const mutation = useMutation();
  const syncing = useMutation();
  if (github.error || !github.data) return <ResourceStatus {...github} />;
  const { connection, profile, lastSyncLabel, candidates } = github.data;
  const demoSource = simulation || connection?.demo === true;
  const connectLabel = demoSource ? '连接模拟仓库' : connection ? '切换用户名并同步' : '连接公开仓库';
  return <section className="ui-form-card">
    {connection && <p className="ui-form-note">{connection.displayName}{connection.demo ? '（模拟）' : ''} · {connection.statusLabel}{connection.readScope && ' · ' + connection.readScope}{lastSyncLabel && ' · 最近同步 ' + lastSyncLabel}</p>}
    {profile && <div className="collection-actions"><span>{profile.name || profile.login}（{profile.login}）</span>
      <SourceLink url={profile.htmlUrl}>查看 GitHub 主页</SourceLink></div>}
    {!demoSource && <p className="page-subtitle">仅匿名读取公开资料与公开仓库，不会写入或访问私有仓库。</p>}
    {connection?.lastErrorCode && <p role="alert">{GITHUB_ERROR_TEXT[connection.lastErrorCode] ?? '同步未完成，请稍后刷新。'}</p>}
    <form onSubmit={e => {
      e.preventDefault();
      void mutation.run(async () => {
        setNotice('');
        await write('POST', '/v1/portfolio/github/connect', { username: username.trim() });
        setNotice('已提交同步，正在读取公开仓库…');
      });
    }}><label className="field"><span className="field-label">{demoSource ? '模拟 GitHub 用户名' : 'GitHub 用户名'}</span>
      <input className="input" value={username} placeholder={connection?.accountLabel || (demoSource ? 'demo-student' : '例如 octocat')} maxLength={39}
        pattern="[A-Za-z0-9][A-Za-z0-9\-]{0,38}" required onChange={e => setUsername(e.target.value)} /></label>
      <div className="collection-actions"><button className="btn" disabled={mutation.busy || !username.trim()}>{connectLabel}</button>
      <button className="btn btn-ghost" type="button" disabled={syncing.busy} onClick={() => void syncing.run(async () => {
      setNotice('');
      try {
        if (connection && connection.status !== 'disconnected') {
          await write('POST', `/v1/connections/${encodeURIComponent(connection.id)}/sync`);
          setNotice('已触发来源同步，正在更新公开仓库…');
        }
      } finally {
        github.reload();
      }
    })}>刷新候选仓库</button></div></form>
    {notice && <p role="status">{notice}</p>}
    {connection?.status === 'ok' && candidates.length === 0 && <p className="page-subtitle">当前没有尚未加入作品集的公开仓库。</p>}
    {candidates.map(repo => {
      const meta = [repo.language, repo.stars > 0 && '★ ' + repo.stars, repo.isFork && 'Fork', repo.archived && '已归档'].filter(Boolean).join(' · ');
      return <div key={repo.id}><h3>{repo.fullName}</h3>
        {meta && <p className="page-subtitle">{meta}</p>}
        {repo.description && <p>{repo.description}</p>}
        <div className="collection-actions">
          <SourceLink url={repo.htmlUrl}>查看仓库</SourceLink>
          <button className="btn" type="button" disabled={!repo.available || mutation.busy} onClick={() => void mutation.run(async () => {
            const item = await write<Project>('POST', '/v1/portfolio/from-repo', { repoId: repo.id });
            navigate(item.href, { replace: true });
          })}>加入作品集</button>
        </div></div>;
    })}
    {(mutation.error || syncing.error) && <p role="alert">{mutation.error || syncing.error}</p>}
  </section>;
}

export function LiveProjectNewPage() {
  const simulation = useLocalSimulation();
  const [name, setName] = useState('');
  const [link, setLink] = useState('');
  const navigate = useNavigate();
  const mutate = useMutation();
  const keyFor = useRequestKey();
  return <div className="collection-live collection-form"><h1 className="page-title">添加作品集</h1>
    <form className="ui-form-card" onSubmit={e => {
      e.preventDefault();
      void mutate.run(async () => {
        const body = { name: name.trim(), link: link.trim() };
        await write('POST', '/v1/portfolio', body, { key: keyFor(body) });
        navigate('/portfolio', { replace: true });
      });
    }}><fieldset disabled={mutate.busy}>
      <label className="field"><span className="field-label">作品名称</span>
        <input className="input" autoFocus required maxLength={100} value={name} onChange={e => setName(e.target.value)} /></label>
      <label className="field"><span className="field-label">作品链接（选填）</span>
        <input className="input" type="url" pattern="https?://.+" maxLength={2000} value={link} onChange={e => setLink(e.target.value)} /></label>
      {mutate.error && <p role="alert">{mutate.error}</p>}
      <div className="ui-form-actions"><Link className="btn" to="/portfolio">取消</Link>
        <button className="btn btn-primary" disabled={!name.trim()}>保存</button></div>
    </fieldset></form>
    <Disclosure className="portfolio-github" summary={simulation ? '从 GitHub 模拟仓库挑选' : '从 GitHub 公开仓库挑选'}>
      <GithubCandidates /></Disclosure>
  </div>;
}

function projectFields(item: Project) {
  return {
    name: item.name, link: item.link || '', group: item.group, role: item.role, summary: item.summary,
    problem: item.problem, contribution: item.contribution, outcome: item.outcome, pinned: item.pinned, hidden: item.hidden, reviewed: false,
  };
}

const GROUP_OPTIONS: Array<SelectOption<Project['group']>> = [
  { value: 'research', label: '研究' }, { value: 'course', label: '课程' }, { value: 'personal', label: '个人项目' }, { value: 'other', label: '其他' },
];

function ProjectEditor({ initial, done }: { initial: Project; done: () => void }) {
  const [base, setBase] = useState(initial);
  const [draft, setDraft] = useState(() => projectFields(initial));
  const change = useMutation<Project>();
  const keyFor = useRequestKey();
  const set = <K extends keyof typeof draft>(key: K, value: typeof draft[K]) => setDraft(prev => ({ ...prev, [key]: value }));
  const save = (event: FormEvent) => {
    event.preventDefault();
    void change.run(async () => {
      const body = { ...draft, name: draft.name.trim(), link: draft.link.trim(), reviewed: draft.reviewed || undefined };
      await write('PATCH', projectPath(base.id), body, { version: base.version, key: keyFor([base.version, body]) });
      done();
    });
  };
  return <form className="ui-form-card" onSubmit={save}><fieldset disabled={change.busy}>
    <label className="field"><span className="field-label">作品名称</span>
      <input autoFocus className="input" required maxLength={100} value={draft.name} onChange={e => set('name', e.target.value)} /></label>
    <label className="field"><span className="field-label">作品链接（选填）</span>
      <input type="url" pattern="https?://.+" className="input" maxLength={2000} value={draft.link} onChange={e => set('link', e.target.value)} /></label>
    <div className="field"><label className="field-label" htmlFor={`project-group-${base.id}`}>分组</label>
      <Select id={`project-group-${base.id}`} label="分组" value={draft.group} options={GROUP_OPTIONS} onChange={group => set('group', group)} /></div>
    {([['role', '我的角色', 100], ['summary', '一句话说明', 300], ['problem', '解决了什么问题', 5000],
      ['contribution', '我具体做了什么', 5000], ['outcome', '有什么结果', 5000]] as const).map(([key, label, max]) =>
        <label className="field" key={key}><span className="field-label">{label}</span>
          <textarea className="textarea" maxLength={max} value={draft[key]} onChange={e => set(key, e.target.value)} /></label>)}
    <div className="collection-actions"><Checkbox checked={draft.pinned} onChange={on => set('pinned', on)}>置顶</Checkbox>
      <Checkbox checked={draft.hidden} onChange={on => set('hidden', on)}>隐藏</Checkbox></div>
    {base.needsReview && <Checkbox checked={draft.reviewed} onChange={on => set('reviewed', on)}>已复核作品，并解除旧仓库关联</Checkbox>}
    {change.error && <p role="alert">{change.error}</p>}
    {change.conflict && <div className="card-subtle collection-conflict"><strong>另一处刚改过这条作品</strong>
      <p className="collection-conflict-hint">你改过的字段会保留，其余采用下面的最新内容。</p><p>{change.conflict.name} · {change.conflict.groupLabel}</p>
      <p>{[change.conflict.summary, change.conflict.role, change.conflict.problem, change.conflict.contribution, change.conflict.outcome].filter(Boolean).join(' · ')}</p>
      <button className="btn" type="button" onClick={() => {
        const latest = change.conflict!;
        const old = projectFields(base);
        const merged = { ...projectFields(latest) };
        for (const key of Object.keys(old) as (keyof typeof old)[]) {
          if (draft[key] !== old[key]) Object.assign(merged, { [key]: draft[key] });
        }
        setBase(latest);
        setDraft(merged);
        change.clearConflict();
      }}>合并更改</button></div>}
    <div className="ui-form-actions"><button className="btn" type="button" onClick={done}>取消</button>
      <button className="btn btn-primary" disabled={!draft.name.trim() || !!change.conflict}>保存修改</button></div>
  </fieldset></form>;
}

export function LiveProjectDetailPage() {
  const { id } = useParams();
  const { state } = useLocation();
  const preview = state?.preview === true;
  const project = useResource<Project>(id ? projectPath(id) : null);
  const navigate = useNavigate();
  const [editingId, setEditingId] = useState('');
  const change = useMutation();
  const item = project.data;
  return <div className="collection-live collection-form"><SourceBackLink fallback={preview ? "/portfolio?view=preview" : "/portfolio"}>返回作品集</SourceBackLink>
    {project.error && item && <p role="alert">{project.error} · 显示上次读取的内容</p>}
    {!item || item.id !== id ? <ResourceStatus {...project} /> : <>
      <h1 className="page-title">{item.name}</h1>
      {editingId === item.id ? <ProjectEditor key={item.id} initial={item} done={() => setEditingId('')} /> :
      <><p className="page-subtitle">{[item.groupLabel, item.role, item.hidden && '已隐藏', item.pinned && '置顶'].filter(Boolean).join(' · ')}</p>
        {item.needsReview && <p role="status">{item.needsReview.message}</p>}
        <p>{item.summary}</p>
        {([['解决了什么问题', item.problem], ['我具体做了什么', item.contribution], ['有什么结果', item.outcome]] as const).map(([label, text]) =>
          text && <section key={label}><h2>{label}</h2><p>{text}</p></section>)}
        <div className="collection-actions">{!preview && <AskHouseBot record={{ type: 'portfolio', id: item.id }} />}<SourceLink url={item.link}>打开作品链接</SourceLink>
          {item.media.map((m, index) => <SourceLink key={index} url={m.url}>{m.caption || '查看附件'}</SourceLink>)}
          {!preview && <><button className="btn" onClick={() => setEditingId(item.id)}>编辑作品</button>
          <button className="btn" disabled={change.busy} onClick={() => {
            if (window.confirm('删除「' + item.name + '」？')) void change.run(async () => {
              await write('DELETE', projectPath(item.id)); navigate('/portfolio', { replace: true });
            });
          }}>删除作品</button></>}</div>
      </>}{change.error && <p role="alert">{change.error}</p>}
    </>}
  </div>;
}
