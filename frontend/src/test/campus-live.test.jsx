import { File } from 'node:buffer';
import { render, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, Link } from 'react-router-dom';
import { makeApp } from '../../../backend/test/helpers';
import { AUTUMN_ICS } from '../../../backend/src/scenarios/demo-1119';
import { AppProvider } from '../store/AppStore';
import { LiveContext } from '../live/api';
import { LiveTodayPage } from '../pages/TodayPage';
import { LiveAssignmentsPage, LiveAssignmentDetailPage, LiveSearchPage, LiveCampusImportPage, LiveCampusAccountPage } from '../live/Campus';
import { pickDate } from './pickers';
import { LiveCalendarPage } from '../live/calendar/Calendar';
import { chooseOption } from './pickers';

let backend;
beforeEach(async () => {
  backend = await makeApp();
  window.localStorage.clear();
  vi.stubGlobal('fetch', async (path, init) => {
    const response = await backend.app.inject({ method: init.method, url: path, headers: init.headers, payload: init.body });
    return new Response(response.payload, { status: response.statusCode });
  });
});
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await backend.close();
});
function open(path) {
  return render(<MemoryRouter initialEntries={[path]}><AppProvider><LiveContext value={{ ownerId: 'owner_demo', localSimulation: true }}>
    <nav><Link to="/today">今天</Link><Link to="/search?q=数据库">搜索</Link><Link to="/campus">校园来源</Link></nav>
    <Routes>
      <Route path="/today" element={<LiveTodayPage />} />
      <Route path="/assignments" element={<LiveAssignmentsPage />} />
      <Route path="/assignments/:assignmentId" element={<LiveAssignmentDetailPage />} />
      <Route path="/search" element={<LiveSearchPage />} />
      <Route path="/campus" element={<LiveCampusAccountPage />} />
      <Route path="/campus/import" element={<LiveCampusImportPage />} />
      <Route path="/calendar" element={<LiveCalendarPage />} />
    </Routes>
  </LiveContext></AppProvider></MemoryRouter>);
}
describe('校园界面与 Fastify、SQLite 联调', () => {
  it('老师改期后，两端首项、搜索与详情一致，个人设置独立于源事实', async () => {
    open('/today');
    await waitFor(() => expect(document.querySelector('[data-mobile-hero-id]')).toHaveTextContent('计算机网络'));
    fireEvent.click(document.querySelector('[data-mobile-sub-id]'));
    fireEvent.click(await screen.findByRole('button', {name: /老师改期至 13:50/}));
    await screen.findByText('11 月 19 日 13:50', {selector: 'strong'});
    chooseOption(screen.getByRole('combobox', {name: /个人提醒/}), '提前 30 分钟');
    await waitFor(() => expect(screen.getByRole('combobox', {name: /个人提醒/})).toHaveTextContent(/30 分钟/));
    fireEvent.click(screen.getByRole('checkbox', {name: '个人已处理'}));
    await waitFor(() => expect(screen.getByRole('checkbox')).toBeChecked());
    expect(screen.getByText('待提交')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', {name: '今天'}));
    await waitFor(() => expect(document.querySelector('[data-schedule-index="0"]')).toHaveTextContent('13:50 截止'));
    expect(document.querySelector('[data-mobile-hero-id]')).toHaveTextContent('10 分钟后截止');
    expect(document.querySelector('[data-schedule-index="1"]')).toHaveTextContent('计算机网络');
    fireEvent.click(screen.getByRole('link', {name: '搜索'}));
    await waitFor(() => expect(screen.getByRole('button', {name: /数据库实验三/})).toHaveTextContent('13:50'));
    fireEvent.click(screen.getByRole('link', {name: '打开结果'}));
    await screen.findByRole('heading', {name:'数据库实验三'});
    expect(screen.getByRole('combobox', {name: /个人提醒/})).toHaveTextContent(/30 分钟/);
    fireEvent.click(screen.getByRole('button', {name: /恢复源截止 23:59/}));
    await screen.findByText('11 月 19 日 23:59', {selector:'strong'});
    fireEvent.click(screen.getByRole('link', {name: '今天'}));
    await waitFor(() => expect(document.querySelector('[data-schedule-index="0"]')).toHaveTextContent('计算机网络'));
  });
  it('缺失作业 ID 明确给出查找失败，无法写入其他作业', async () => {
    open('/assignments/missing');
    expect(await screen.findByRole('alert')).toHaveTextContent('作业');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });
  it('其他设备改提醒后，旧版本被拒绝，用户可在最新版本上继续操作', async () => {
    const assignments = (await backend.get('/v1/campus/assignments')).body.items;
    const item = assignments.find(a => a.title === '数据库实验三');
    open(item.href);
    await screen.findByRole('heading', {name:item.title});
    const other = await backend.send('PUT', '/v1/campus/assignments/' + item.id + '/personal', {reminderOffsetMinutes:10}, {'if-match':'"' + item.personal.version + '"'});
    expect(other.status).toBe(200);
    fireEvent.click(screen.getByRole('checkbox'));
    await screen.findByText(/内容已在其他设备更新/);
    await waitFor(() => expect(screen.getByRole('combobox', {name: /个人提醒/})).toHaveTextContent(/10 分钟/));
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox'));
    await waitFor(() => expect(screen.getByRole('checkbox')).toBeChecked());
    expect(screen.getByRole('combobox', {name: /个人提醒/})).toHaveTextContent(/10 分钟/);
  });
  it('首次设置以周一为准，损坏文件可重新选择，确认前课表为空', async () => {
    await backend.close();
    backend = await makeApp({}, { seed: false });
    backend.ctx.db.run('INSERT INTO owners (id,display_name,created_at) VALUES (?,?,?)', ['owner_demo', '测试用户', Date.now()]);
    open('/campus/import');
    await screen.findByRole('heading', {name: '设置学期'});
    fireEvent.change(screen.getByLabelText('学期名称'), {target:{value:'秋季学期'}});
    const monday = screen.getByLabelText('第一教学周周一');
    fireEvent.click(monday);
    // Only Mondays can be picked: 9 月 1 日 is a Tuesday.
    const panel = document.getElementById(monday.getAttribute('aria-controls'));
    for (let i = 0; i < 6 && !within(panel).queryByRole('button', {name:'2026 年 9 月 1 日 周二'}); i++) fireEvent.click(within(panel).getByRole('button', {name:'上个月'}));
    expect(within(panel).getByRole('button', {name:'2026 年 9 月 1 日 周二'})).toBeDisabled();
    pickDate(monday, '2026-08-31');
    expect(monday).toHaveAttribute('value', '2026-08-31');
    fireEvent.click(screen.getByRole('button', {name:'保存学期'}));
    const input = await screen.findByLabelText(/iCalendar 文件/);
    const upload = (contents, name) => {
      fireEvent.change(input, {target:{files:[new File([contents],name,{type:'text/calendar'})]}});
      fireEvent.click(screen.getByRole('button',{name:/预览导入/}));
    };
    upload('bad calendar','损坏.ics');
    await waitFor(() => expect(screen.getByRole('status')).not.toBeEmptyDOMElement());
    expect(screen.queryByRole('button', {name:'确认导入'})).toBeNull();
    upload(AUTUMN_ICS,'秋季.ics');
    await screen.findByRole('heading', {name:'课表变更预览'});
    expect((await backend.get('/v1/campus/timetable?week=12')).body.days.flatMap(day => day.entries)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button',{name:'放弃预览'}));
    await screen.findByLabelText(/iCalendar 文件/);
    expect((await backend.get('/v1/campus/sources')).body.timetable.lastImport).toBeNull();
  });
  it('导入真实 ICS，先预览再确认，重复上传为空差量，畅课同步时间独立', async () => {
    const sourceBefore = (await backend.get('/v1/campus/sources')).body;
    const count = async () => (await backend.get('/v1/campus/timetable')).body.days.flatMap(d => d.entries).length;
    const before = await count();
    open('/campus/import');
    const file = new File([AUTUMN_ICS], '秋季学期.ics', {type:'text/calendar'});
    async function upload() {
      fireEvent.change(await screen.findByLabelText(/iCalendar 文件/), {target:{files:[file]}});
      fireEvent.click(screen.getByRole('button', {name:/预览导入/}));
      await screen.findByRole('heading', {name:'课表变更预览'});
    }
    await upload();
    expect(screen.getByText(/新增 4 门课 · 合并 1 项重复/)).toBeInTheDocument();
    expect(await count()).toEqual(before);
    fireEvent.click(screen.getByRole('button', {name:'确认导入'}));
    await screen.findByRole('heading', {name:'实际导入结果'});
    expect(await count()).toEqual(before + 4);
    fireEvent.click(screen.getByRole('button', {name:'选择其他文件'}));
    await upload();
    expect(screen.getByText('课表没有变化，无需导入')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', {name:'确认导入'}));
    await screen.findByRole('heading', {name:'实际导入结果'});
    expect(await count()).toEqual(before + 4);
    const sourceAfter = (await backend.get('/v1/campus/sources')).body;
    expect(sourceAfter.timetable.lastImport.fileName).toBe(file.name);
    expect(sourceAfter.lms.lastSuccessAt).toBe(sourceBefore.lms.lastSuccessAt);
  });

  it('畅课作业支持按课程目录切换、全局待交优先与行内勾选个人已处理', async () => {
    open('/assignments');
    const rail = await screen.findByRole('navigation', { name: '课程目录' });
    expect(rail).toHaveTextContent('全部课程');
    expect(rail).toHaveTextContent('数据库系统');
    expect(rail).toHaveTextContent('软件工程');
    expect(rail).toHaveTextContent('机器学习');

    // All-courses view surfaces upcoming pending items and folds submitted history inside <details>.
    expect(screen.getByRole('heading', { name: '待提交 · 即将截止' })).toBeInTheDocument();
    const historyDetails = document.querySelector('details.asg-history');
    expect(historyDetails).not.toBeNull();
    expect(historyDetails).not.toHaveAttribute('open');

    // Inline toggle of personal handled updates SQLite without altering Changke source status.
    const dbCheck = screen.getByRole('checkbox', { name: /标记「数据库实验三」为个人已处理/ });
    expect(dbCheck).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(dbCheck);
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /取消标记「数据库实验三」为个人已处理/ })).toHaveAttribute('aria-checked', 'true'));
    const reloaded = (await backend.get('/v1/campus/assignments?externalCourseId=lms-db')).body.items[0];
    expect(reloaded.personal.handled).toBe(true);
    expect(reloaded.platformStatus).toBe('pending');

    // Switch to a specific course with submitted work: shows course header and expanded 已提交 section.
    fireEvent.click(screen.getByRole('button', { name: /软件工程/ }));
    await screen.findByRole('heading', { level: 1, name: '软件工程' });
    expect(screen.getByRole('heading', { name: '已提交' })).toBeInTheDocument();
    expect(screen.getByText('软件工程小组报告')).toBeInTheDocument();
    expect(screen.queryByText('数据库实验三')).toBeNull();

    // Switch to failed-sync course: shows calm per-course issue notice and its cached assignment.
    fireEvent.click(screen.getByRole('button', { name: /机器学习/ }));
    await screen.findByRole('heading', { level: 1, name: '机器学习' });
    expect(screen.getByText(/机器学习本次暂未更新/)).toBeInTheDocument();
    expect(screen.getByText('机器学习作业五')).toBeInTheDocument();

    // Move a pending deadline into the past and verify overdue semantics on all-courses view.
    await backend.send('PATCH', '/v1/dev/mock/changke/assignments/lms-a-db-lab3', { deadlineAt: '2026-11-18T23:59:00+08:00' });
    fireEvent.click(within(rail).getByRole('button', { name: /全部课程/ }));
    await screen.findByRole('heading', { name: '逾期未交' });
    expect(screen.getAllByText('逾期未交').length).toBeGreaterThanOrEqual(2);
  });
});
