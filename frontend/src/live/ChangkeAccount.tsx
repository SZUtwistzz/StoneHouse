import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, useResource, write, type Get } from './api';
import { beijingTime } from './CampusShared';
import { useWorkbenchAction } from './WorkbenchShared';
import { Skeleton } from '../components/ui';

const path = '/v1/campus/changke';
const headings = {
  unconfigured: '未连接深大畅课', pending: '已排入同步计划', ok: '已连接畅课',
  needs_verification: '需要学校验证', credentials_rejected: '学校未接受账号或密码', unavailable: '畅课暂时不可用',
};
type Setup = Get<typeof path>;
type Courses = Get<'/v1/campus/changke/courses'>;
type Course = Courses['items'][number];
type Source = Get<'/v1/campus/sources'>['lms'];

function privateViewer(value: string) {
  const url = new URL(value);
  if (!['http://127.0.0.1:5177', 'http://localhost:5177'].includes(url.origin) || url.username || url.password ||
      url.pathname !== '/vnc.html' || url.searchParams.size !== 2 || url.searchParams.get('autoconnect') !== 'true' || url.searchParams.get('resize') !== 'scale' ||
      !/^#password=[^&#]+$/.test(url.hash)) throw Error('验证窗口地址无效');
  return url.href;
}

function CourseName({ course }: { course: Course }) {
  if (course.sourceUrl) {
    try {
      const url = new URL(course.sourceUrl);
      if (url.origin === 'https://lms.szu.edu.cn' && !url.username && !url.password) {
        return <a className="changke-course-link" href={url.href} target="_blank" rel="noopener noreferrer">{course.name}</a>;
      }
    } catch { /* A cached course may have no usable school URL. */ }
  }
  return course.courseId
    ? <Link className="changke-course-link" to={'/courses/' + encodeURIComponent(course.courseId)} state={{ returnTo: '/campus' }}>{course.name}</Link>
    : <span>{course.name}</span>;
}

function CourseList({ courses }: { courses: ReturnType<typeof useResource<Courses>> }) {
  if (!courses.data) {
    if (courses.error) return <p role="alert">课程名单暂时无法读取。 <button className="btn" onClick={courses.reload}>重读课程名单</button></p>;
    return <Skeleton label="正在读取课程名单…" lines={3} />;
  }
  const items = courses.data.items;
  return <>
    {courses.error && <p role="alert">课程名单暂时无法更新，显示上次读取的名单。 <button className="btn" onClick={courses.reload}>重读课程名单</button></p>}
    {items.length > 0 ? <details className="changke-courses"><summary>本学期课程（{items.length} 门）</summary>
      <ul>{items.map(course => <li key={course.externalCourseId}><CourseName course={course} />
        {course.status === 'failed' && <small className="campus-muted">{course.lastSuccessAt ? '本次未更新 · 缓存于 ' + beijingTime(course.lastSuccessAt) : '本次未更新 · 暂无缓存'}</small>}
      </li>)}</ul>
    </details> : <p className="campus-muted">暂无已同步的课程。</p>}
  </>;
}

function Settings({ snapshot, source, reload, readError }: { snapshot: Setup; source: Source; reload: () => void; readError: boolean }) {
  const [receipt, setReceipt] = useState<{ before: Setup; after: Setup } | null>(null);
  const setup = receipt?.before === snapshot ? receipt.after : snapshot;
  const courses = useResource<Courses>(path + '/courses');
  const action = useWorkbenchAction();
  const [mode, setMode] = useState<'edit' | 'disconnect' | null>(null);
  const [consent, setConsent] = useState(false);
  const [notice, setNotice] = useState('');
  const [viewerLink, setViewerLink] = useState('');
  const edit = useRef<HTMLButtonElement>(null);
  const disconnect = useRef<HTMLButtonElement>(null);
  const username = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const reloadCourses = courses.reload;
  const refresh = useCallback(() => { reload(); reloadCourses(); }, [reload, reloadCourses]);
  const openingTab = useRef<Window | null>(null);
  const cleanupPending = !setup.connected && setup.status === 'unavailable';
  const checking = setup.status === 'pending' || setup.status === 'needs_verification' || cleanupPending;

  useEffect(() => () => { openingTab.current?.close(); }, []);

  useEffect(() => {
    const visible = () => { if (document.visibilityState !== 'hidden') refresh(); };
    window.addEventListener('focus', visible);
    window.addEventListener('pageshow', visible);
    document.addEventListener('visibilitychange', visible);
    const timer = checking ? window.setInterval(visible, 10000) : undefined;
    return () => {
      window.removeEventListener('focus', visible);
      window.removeEventListener('pageshow', visible);
      document.removeEventListener('visibilitychange', visible);
      window.clearInterval(timer);
    };
  }, [checking, refresh]);

  useEffect(() => {
    if (setup.status !== 'needs_verification') setViewerLink('');
  }, [setup.status]);

  useEffect(() => {
    if (!viewerLink) return;
    const timer = window.setTimeout(() => setViewerLink(''), 60000);
    return () => window.clearTimeout(timer);
  }, [viewerLink]);

  useEffect(() => {
    if (mode === 'edit') username.current?.focus();
    if (mode === 'disconnect') cancel.current?.focus();
  }, [mode]);

  function show(next: typeof mode) {
    setMode(next); setConsent(false); setNotice(''); setViewerLink(''); action.clearError();
  }

  function close() {
    const target = mode === 'disconnect' ? disconnect : edit;
    show(null);
    requestAnimationFrame(() => target.current?.focus());
  }

  function accept(after: Setup) {
    setReceipt({ before: snapshot, after });
    show(null);
    requestAnimationFrame(() => edit.current?.focus());
  }

  function failed(cause: unknown) {
    if (cause instanceof ApiError && cause.code === 'SZU_ACCOUNT_BOUND') {
      setNotice('更换账号需要先取消编辑，再断开当前连接。');
    } else if (cause instanceof ApiError && ['SZU_RESET_REQUIRED', 'SZU_RESET_UNAVAILABLE'].includes(cause.code ?? '')) {
      setMode(null);
      setNotice('学校会话尚未清理完成，可重试清理连接。');
    } else if (cause instanceof ApiError && cause.code === 'SZU_RETRY_COOLDOWN') {
      setNotice('距离上次尝试未满 10 分钟，请稍后再试。');
    } else if (cause instanceof ApiError && cause.code === 'SZU_RETRY_NOT_NEEDED') {
      setNotice('当前连接状态无需手动重试，已刷新最新进度。');
    } else {
      setNotice('');
    }
    refresh();
  }

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!consent || action.busy || readError) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const body = { account: String(values.get('account') ?? '').trim(), password: String(values.get('password') ?? '') };
    if (!body.account || !body.password) {
      setNotice('请填写深大账号和密码。');
      form.querySelector<HTMLInputElement>(body.account ? '[name=password]' : '[name=account]')?.focus();
      return;
    }
    setNotice('');
    form.reset();
    setConsent(false);
    void action.run('connect', key => write<Setup>('POST', path + '/connect', body, { key }), accept, failed);
  }

  function verify() {
    if (action.busy || readError) return;
    setViewerLink(''); setNotice('');
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    openingTab.current = tab;
    void action.run('verify', async key => {
      const { url } = await write<{ url: string }>('POST', path + '/verify', undefined, { key, refresh: false });
      return privateViewer(url);
    }, safe => {
      if (tab && !tab.closed) tab.location.replace(safe);
      else setViewerLink(safe);
      openingTab.current = null;
    }, cause => { tab?.close(); openingTab.current = null; failed(cause); });
  }

  function sync() {
    if (!source) return;
    setNotice('');
    void action.run('sync', key => write<{ queued: boolean }>('POST', '/v1/connections/' + encodeURIComponent(source.id) + '/sync', undefined, { key }),
      result => setNotice(result.queued ? '同步已加入队列。' : '已沿用现有同步计划，到期后会自动读取。'), failed);
  }

  function retry() {
    if (action.busy || readError) return;
    setNotice('');
    void action.run('retry', key => write<Setup>('POST', path + '/retry', undefined, { key }), after => {
      accept(after);
      setNotice('已安排重试同步，稍后刷新查看最新结果。');
    }, failed);
  }

  const disabled = action.busy || readError;
  return <div className="campus-stack changke-setup">
    <strong role="status">{headings[setup.status]}</strong>
    {setup.status === 'needs_verification' && <p>请打开学校验证窗口，按深大页面的提示完成验证。返回后会自动更新状态。</p>}
    {setup.status === 'pending' && <p className="campus-muted">工作台将按同步计划读取，返回此页可查看进度。</p>}
    {setup.status === 'credentials_rejected' && <p>请用原账号更新密码。若要更换账号，请先断开当前连接。</p>}
    {setup.status === 'unavailable' && <p>{cleanupPending ? '保存的凭据已撤销，正在清理学校会话。' : (setup.lastNote ? setup.lastNote + '。' : '暂时无法从学校取得新数据。')}已有课程和作业仍可查看。</p>}
    {setup.status === 'unavailable' && !cleanupPending && setup.lastErrorCode && <p className="campus-muted">诊断代码 · {setup.lastErrorCode}</p>}
    {setup.status === 'ok' && setup.lastNote && setup.lastNote !== '已同步本人课程和作业' && <p className="campus-muted">{setup.lastNote}</p>}
    {setup.intervalMinutes && <p className="campus-muted">自动同步间隔 · {setup.intervalMinutes} 分钟</p>}
    {setup.nextReadAt && <p className="campus-muted">最早下次读取 · <time dateTime={setup.nextReadAt}>{beijingTime(setup.nextReadAt)}</time>（北京时间）</p>}
    {setup.status === 'unavailable' && !cleanupPending && setup.retryAvailableAt && <p className="campus-muted">最早手动重试 · <time dateTime={setup.retryAvailableAt}>{beijingTime(setup.retryAvailableAt)}</time>（北京时间）</p>}
    {setup.lastSuccessAt && <p className="campus-muted">{setup.status === 'ok' ? '最近成功同步' : '上次成功同步的缓存'} · {beijingTime(setup.lastSuccessAt)}（北京时间）</p>}
    {readError && <p role="alert">暂时无法核对连接状态。 <button className="btn" onClick={refresh}>重新读取</button></p>}
    {mode === 'edit' ? <form className="card-subtle campus-stack changke-form" autoComplete="off" noValidate onSubmit={connect}
      onKeyDown={e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing && !action.busy) close(); }}>
      <h3>Stone House 畅课连接设置</h3>
      <p>Stone House 会在新加坡加密保存你的深大账号和密码，用于只读同步本人课程、作业和截止时间。</p>
      <p>学校要求额外验证时，请用手机按学校提示完成。可随时在此断开连接并移除保存的凭据。</p>
      <label className="field-label">深大统一身份认证账号<input ref={username} className="input" name="account" autoCapitalize="none" spellCheck={false} autoComplete="off" disabled={disabled} required /></label>
      <label className="field-label">深大统一身份认证密码<input className="input" name="password" type="password" autoComplete="off" disabled={disabled} required /></label>
      <label className="changke-consent"><input type="checkbox" checked={consent} disabled={disabled} onChange={e => setConsent(e.target.checked)} />我同意在新加坡加密保存账号和密码并开启后台同步</label>
      <div className="campus-actions"><button className="btn btn-primary" disabled={!consent || disabled}>保存并开始同步</button>
        <button type="button" className="btn" disabled={action.busy} onClick={close}>取消</button></div>
    </form> : mode === 'disconnect' ? <div className="card-subtle campus-stack" role="group" aria-label="确认断开深大畅课"
      onKeyDown={e => { if (e.key === 'Escape' && !action.busy) close(); }}>
      <p>{cleanupPending ? '再次请求清理已断开的学校会话。' : '断开后将移除保存的深大凭据，停止后台同步。'}</p>
      <div className="campus-actions"><button className="btn" ref={cancel} disabled={action.busy} onClick={close}>取消</button>
        <button className="btn" disabled={disabled} onClick={() => void action.run('disconnect', key => write<Setup>('POST', path + '/disconnect', undefined, { key }), accept, failed)}>确认断开</button></div>
    </div> : <div className="campus-actions">
      {setup.status === 'needs_verification' && <button className="btn btn-primary" disabled={disabled} onClick={verify}>打开学校验证</button>}
      {setup.connected && setup.status === 'unavailable' && !cleanupPending && <button className="btn btn-primary" disabled={disabled} onClick={retry}>重试同步</button>}
      {viewerLink && setup.status === 'needs_verification' && <a className="btn" href={viewerLink} target="_blank" rel="noopener noreferrer" onClick={() => setViewerLink('')}>在新标签页继续验证</a>}
      {!cleanupPending && <button ref={edit} className={setup.connected && setup.status !== 'credentials_rejected' ? 'btn' : 'btn btn-primary'} disabled={disabled} onClick={() => show('edit')}>{setup.connected ? '更新登录信息' : '连接深大畅课'}</button>}
      {(setup.connected || cleanupPending) && <button ref={disconnect} className="btn" disabled={disabled} onClick={() => show('disconnect')}>{cleanupPending ? '重试清理连接' : '断开连接'}</button>}
    </div>}
    {action.busy && <p role="status">正在处理…</p>}
    {action.error ? <p role="alert">{notice || '请求未完成，请刷新连接状态后重试。'}</p> : notice && <p role="status">{notice}</p>}
    {setup.connected && source && !source.demo && source.coverage && <p className="campus-muted">{source.coverage.label}</p>}
    <CourseList courses={courses} />
    <div className="campus-actions"><Link className="btn" to="/assignments">查看作业</Link>
      {source?.canRead && !source.demo && setup.connected && setup.status === 'ok' && <button className="btn" disabled={disabled || !!mode} onClick={sync}>立即同步</button>}
      <button className="btn" disabled={action.busy} onClick={refresh}>刷新状态</button></div>
  </div>;
}

export function ChangkeAccount({ source, reloadSources, children }: { source: Source; reloadSources: () => void; children: ReactNode }) {
  const result = useResource<Setup>(path);
  const reloadAccount = result.reload;
  const reload = useCallback(() => { reloadAccount(); reloadSources(); }, [reloadAccount, reloadSources]);
  if (result.loading) return <Skeleton label="正在读取畅课连接…" lines={2} />;
  if (!result.data?.enabled) return <>{children}</>;
  return <Settings snapshot={result.data} source={source} reload={reload} readError={!!result.error} />;
}
