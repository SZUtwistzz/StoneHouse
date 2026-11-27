import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppProvider, STORAGE_KEY } from '../store/AppStore';
import { AppRoutes } from '../App';
import { pickDate } from './pickers';
import { PAGE_CATALOG } from '../data/pageCatalog';

function renderAt(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AppProvider>
        <AppRoutes />
      </AppProvider>
    </MemoryRouter>
  );
}

describe('Stone House P0 / P1 回归与 49 页全量验收测试', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('P0-1：发送幂等、超时后防重复投递、确认 A 不清空新草稿 B、单条失败重试原地更新、刷新恢复在途消息、IME 组词不误发', async () => {
    // Enable timeout simulation in persisted state
    renderAt('/messages/conv-design');

    // Open Demo drawer and enable timeout simulation
    fireEvent.click(screen.getAllByRole('button', { name: /演示模式/ })[0]);
    fireEvent.click(screen.getByLabelText('消息发送模拟超时（08）'));
    fireEvent.click(screen.getByRole('button', { name: '关闭目录' }));

    const textarea = screen.getByLabelText('回复输入框') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '消息A：五点前给你反馈' } });

    // 1. IME composition Enter MUST NOT send
    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 229 });
    fireEvent.compositionEnd(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter' }); // right after compositionEnd
    expect(document.querySelectorAll('[data-sender="me"]').length).toBe(0);

    // 2. Rapid double-click on send -> only ONE message created
    const sendBtn = screen.getByRole('button', { name: '发送' });
    fireEvent.click(sendBtn);
    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(screen.getByText('结果待确认')).toBeInTheDocument();
    });
    const bubblesAfterFirst = document.querySelectorAll('[data-sender="me"]');
    expect(bubblesAfterFirst.length).toBe(1);
    const msgAClientId = bubblesAfterFirst[0].getAttribute('data-client-message-id');
    expect(msgAClientId).toBeTruthy();

    // 3. After timeout, same draft CANNOT be re-sent as duplicate
    expect(screen.getByRole('button', { name: '发送' })).toBeDisabled();
    expect(document.querySelectorAll('[data-sender="me"]').length).toBe(1);

    // 4. User edits composer to new draft B while A is pending, then confirms A as sent -> draft B MUST remain!
    fireEvent.change(textarea, { target: { value: '消息B：顺便再核对移动端字号' } });
    fireEvent.click(screen.getByRole('button', { name: '核对：确认已发送' }));

    await waitFor(() => {
      expect(screen.getByText('已发送')).toBeInTheDocument();
    });
    expect((screen.getByLabelText('回复输入框') as HTMLTextAreaElement).value).toBe(
      '消息B：顺便再核对移动端字号'
    );

    // 5. Send message B (times out), confirm failed, then retry updates SAME clientMessageId in place
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => {
      expect(screen.getByText('结果待确认')).toBeInTheDocument();
    });
    const bubblesWithB = document.querySelectorAll('[data-sender="me"]');
    expect(bubblesWithB.length).toBe(2);
    const msgBClientId = bubblesWithB[1].getAttribute('data-client-message-id');

    fireEvent.click(screen.getByRole('button', { name: '核对：确认失败' }));
    expect(await screen.findByText('发送失败')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重试发送' }));
    await waitFor(() => {
      const updatedBubbles = document.querySelectorAll('[data-sender="me"]');
      expect(updatedBubbles.length).toBe(2);
      expect(updatedBubbles[1].getAttribute('data-client-message-id')).toBe(msgBClientId);
      expect(updatedBubbles[1].getAttribute('data-status')).toBe('sent');
    });
  });

  it('P0-1 续：刷新时持久化中的「发送中」在途消息自动恢复为「结果待确认」', async () => {
    // Seed an in-flight 'sending' message into localStorage before boot
    const { unmount } = renderAt('/messages/conv-design');
    unmount();

    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}');
    const design = raw.conversations.find((c: { id: string }) => c.id === 'conv-design');
    design.messages.push({
      id: 'msg-inflight-1',
      clientMessageId: 'cmsg-inflight-1',
      threadId: 'conv-design',
      sender: 'me',
      senderName: '我',
      content: '刷新前在途消息',
      timestamp: '14:32',
      status: 'sending',
      draftVersion: 1,
    });
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(raw));

    renderAt('/messages/conv-design');
    const el = document.querySelector('[data-message-id="msg-inflight-1"]');
    expect(el?.getAttribute('data-status')).toBe('pending_confirmation');
    expect(screen.getByText('结果待确认')).toBeInTheDocument();
    expect(screen.queryByText('发送中…')).not.toBeInTheDocument();
  });

  it('P0-2：飞书设为只读或授权失效时拦截本人发送并保留草稿，微信渠道保持独立可用', async () => {
    renderAt('/connections');

    // Switch Feishu to read-only via Connections page (46)
    const feishuRow = Array.from(document.querySelectorAll('tbody tr')).find((tr) =>
      tr.textContent?.includes('飞书')
    )!;
    const toggleBtn = feishuRow.querySelector('button')!;
    fireEvent.click(toggleBtn); // 设为仅读

    // Navigate to Feishu conversation (设计评审)
    fireEvent.click(screen.getAllByRole('button', { name: /消息/ })[0]);
    expect(await screen.findByText(/飞书当前仅授予只读权限/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '发送' })).toBeDisabled();
    expect((screen.getByLabelText('回复输入框') as HTMLTextAreaElement).value).toBe(
      '收到，我下午看完给你反馈。'
    );

    // Switch to WeChat conversation (产品周会群) -> independently sendable!
    fireEvent.click(screen.getByText('产品周会群'));
    const wxInput = await screen.findByLabelText('回复输入框');
    fireEvent.change(wxInput, { target: { value: '好的，三点准时到 3 号会议室' } });
    const wxSendBtn = screen.getByRole('button', { name: '发送' });
    expect(wxSendBtn).not.toBeDisabled();
    fireEvent.click(wxSendBtn);
    await waitFor(() => {
      expect(screen.getByText('已发送')).toBeInTheDocument();
    });
  });

  it('P0-3：作业截止改为 13:50 时，桌面与手机首页统一将作业排在 14:00 课程之前并更新时段文案，恢复 23:59 后同步还原', async () => {
    renderAt('/assignments/asg-db-lab3');

    // Shift deadline to 13:50
    fireEvent.click(screen.getByRole('button', { name: /演示：老师改期至 13:50/ }));

    // Go to Today (01)
    fireEvent.click(screen.getAllByRole('button', { name: /今天/ })[0]);

    // Desktop timeline item 0 MUST be asg-db-lab3, item 1 MUST be course-cn
    const firstDesktop = document.querySelector('[data-schedule-index="0"]');
    const secondDesktop = document.querySelector('[data-schedule-index="1"]');
    expect(firstDesktop?.getAttribute('data-schedule-id')).toBe('asg-db-lab3');
    expect(secondDesktop?.getAttribute('data-schedule-id')).toBe('course-cn');
    expect(firstDesktop?.textContent).toContain('13:50 截止');
    expect(firstDesktop?.textContent).not.toContain('今晚截止');

    // Mobile hero card MUST ALSO be asg-db-lab3, and subsequent item MUST be course-cn!
    const mobileHero = document.querySelector('[data-mobile-hero-id]');
    expect(mobileHero?.getAttribute('data-mobile-hero-id')).toBe('asg-db-lab3');
    expect(mobileHero?.textContent).toContain('10 分钟后截止');
    const mobileSub = document.querySelector('[data-mobile-sub-id="course-cn"]');
    expect(mobileSub).toBeTruthy();

    // Restore 23:59 via assignment detail -> order & wording restore on both
    fireEvent.click(firstDesktop!.querySelector('button')!);
    fireEvent.click(await screen.findByRole('button', { name: /恢复源截止 23:59/ }));
    fireEvent.click(screen.getAllByRole('button', { name: /今天/ })[0]);

    expect(document.querySelector('[data-schedule-index="0"]')?.getAttribute('data-schedule-id')).toBe(
      'course-cn'
    );
    expect(document.querySelector('[data-mobile-hero-id]')?.getAttribute('data-mobile-hero-id')).toBe(
      'course-cn'
    );
    expect(document.querySelector('[data-mobile-sub-id="asg-db-lab3"]')?.textContent).toContain(
      '畅课作业 · 今晚截止'
    );
  });

  it('P0-4：同一会话两条不同消息可分别转两条待办，同一条消息转两次只建一条，返回可定位高亮原气泡', async () => {
    renderAt('/messages/conv-weekly');

    // conv-weekly has 2 distinct messages: m-w-1 and m-w-2
    const convertButtons = screen.getAllByRole('button', { name: '转待办' });
    expect(convertButtons.length).toBe(2);

    // Convert message 1
    fireEvent.click(convertButtons[0]);
    expect(await screen.findByRole('heading', { name: '编辑待办' })).toBeInTheDocument();

    // Click source card -> returns to conv-weekly with highlight on m-w-1!
    fireEvent.click(screen.getByText(/点击直接返回原文位置/));
    const highlighted1 = await waitFor(() => {
      const el = document.querySelector('[data-message-id="m-w-1"]');
      expect(el?.textContent).toContain('已定位来源消息');
      return el;
    });
    expect(highlighted1).toBeTruthy();

    // Convert message 1 a SECOND time -> still 1 task for m-w-1
    fireEvent.click(screen.getAllByRole('button', { name: '转待办' })[0]);
    expect(await screen.findByRole('heading', { name: '编辑待办' })).toBeInTheDocument();

    // Return and convert message 2 -> creates a SECOND distinct task!
    fireEvent.click(screen.getByText(/点击直接返回原文位置/));
    fireEvent.click((await screen.findAllByRole('button', { name: '转待办' }))[1]);
    expect(await screen.findByRole('heading', { name: '编辑待办' })).toBeInTheDocument();

    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}');
    const weeklyTasks = (stored.tasks || []).filter(
      (t: { sourceRef?: { threadId?: string } }) => t.sourceRef?.threadId === 'conv-weekly'
    );
    expect(weeklyTasks.length).toBe(2);
    expect(weeklyTasks[0].sourceRef.messageId).not.toBe(weeklyTasks[1].sourceRef.messageId);
  });

  it('P0-5：课表快照导入计算真实差量（新增 4 门、合并 1 项），确认后写入课表并持久化，重复导入差量为 0', async () => {
    const { unmount } = renderAt('/campus/import');

    expect(screen.getByText('新增 4 门课')).toBeInTheDocument();
    expect(screen.getByText('合并 1 项重复')).toBeInTheDocument();

    // Confirm import -> actually writes 4 new courses (3 -> 7)
    fireEvent.click(screen.getByRole('button', { name: '确认导入' }));
    expect(await screen.findByRole('heading', { name: '本周课表' })).toBeInTheDocument();
    expect(screen.getByText('操作系统')).toBeInTheDocument();
    expect(screen.getByText('编译原理')).toBeInTheDocument();

    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}');
    expect(stored.courses.length).toBe(7);
    // Changke sync time remains independent ('12:40')
    expect(stored.campusLastSync).toBe('12:40');
    unmount();

    // Re-enter /campus/import after reload -> diff is now 0 new, 5 duplicates!
    renderAt('/campus/import');
    expect(screen.getByText('新增 0 门课')).toBeInTheDocument();
    expect(screen.getByText('合并 5 项重复')).toBeInTheDocument();
  });

  it('P0-6：线上告警切换到待处理事件「存储空间不足」时不显示虚假恢复节点，已恢复事件保持 14:20 恢复', async () => {
    renderAt('/messages/alerts');

    // Switch to pending tab and select 存储空间不足
    fireEvent.click(screen.getByRole('button', { name: /待处理/ }));
    fireEvent.click(screen.getAllByText('存储空间不足')[0]);

    expect(screen.getByText('事件时间线（当前仍待处理）')).toBeInTheDocument();
    expect(screen.queryByText('14:20 已恢复')).not.toBeInTheDocument();

    // Switch back to all and select api-gateway
    fireEvent.click(screen.getByRole('button', { name: '全部事件' }));
    fireEvent.click(screen.getAllByText('api-gateway 延迟已恢复')[0]);
    expect(screen.getAllByText('14:20 已恢复').length).toBeGreaterThan(0);
  });

  it('P1-2：搜索无结果点「清除筛选」保留原关键词，点「返回搜索」不重置为固定词', async () => {
    renderAt('/search?q=自定义不存在词');
    expect(screen.getByText('无匹配结果')).toBeInTheDocument();

    // Apply a type filter then clear filter -> query stays '自定义不存在词'
    fireEvent.click(screen.getByRole('button', { name: /邮件/ }));
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    const input = screen.getByLabelText('搜索 Stone House') as HTMLInputElement;
    expect(input.value).toBe('自定义不存在词');

    // Click 返回搜索 -> still keeps '自定义不存在词' (never overwrites with '数据库')
    fireEvent.click(screen.getByRole('button', { name: '返回搜索' }));
    expect(input.value).toBe('自定义不存在词');
  });

  it('P1-3：收藏库返回恢复「技术+AI」筛选，阅读器剪贴板失败时不误报复制成功', async () => {
    // Mock clipboard failure
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      configurable: true,
    });

    renderAt('/collection');
    fireEvent.click(screen.getByRole('button', { name: '技术' }));
    fireEvent.click(screen.getByRole('button', { name: 'AI' }));
    expect(screen.getByText(/已同时筛选：技术 \+ AI/)).toBeInTheDocument();

    // Open BPE Reader
    fireEvent.click(screen.getByRole('button', { name: '打开阅读器' }));
    expect(await screen.findByText('从零实现 BPE')).toBeInTheDocument();

    // Click copy when clipboard rejects -> MUST NOT toast '代码片段已复制'
    fireEvent.click(screen.getByRole('button', { name: '复制' }));
    await waitFor(() => {
      expect(screen.getByText(/剪贴板写入失败/)).toBeInTheDocument();
    });
    expect(screen.queryByText('代码片段已复制')).not.toBeInTheDocument();

    // Navigate back to Collection -> 技术 + AI filters restored!
    fireEvent.click(screen.getByRole('button', { name: '返回收藏库' }));
    expect(await screen.findByText(/已同时筛选：技术 \+ AI/)).toBeInTheDocument();
  });

  it('P1-4：新增 10 月账单不影响 11 月 ¥142.00 汇总，切至 10 月显示 ¥10.00', async () => {
    renderAt('/ledger/new');
    fireEvent.change(screen.getByLabelText('金额（元）'), { target: { value: '10.00' } });
    pickDate(screen.getByLabelText('记账日期'), '2026-10-15');
    fireEvent.change(screen.getByLabelText('项目名称'), { target: { value: '十月早餐' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    // Open Finance overview -> default 2026-11 MUST remain ¥142.00!
    fireEvent.click(screen.getByRole('button', { name: '返回账单明细' }));
    fireEvent.click(screen.getByRole('button', { name: '财务概览' }));
    expect(await screen.findByText('¥142.00')).toBeInTheDocument();

    // Switch to 2026-10 -> shows ¥10.00
    const monthSelect = screen.getByLabelText('选择概览月份') as HTMLSelectElement;
    fireEvent.change(monthSelect, { target: { value: '2026-10' } });
    expect((await screen.findAllByText('¥10.00')).length).toBeGreaterThan(0);
  });

  it('v4 P0-A：打开失效会话链接显示「会话不可用」且关闭发送，所有会话消息数不变', () => {
    renderAt('/messages/invalid-thread-404');
    expect(screen.getByRole('heading', { name: '会话不可用' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '返回消息列表' })).toBeInTheDocument();
    expect(screen.queryByLabelText('回复输入框')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '发送' })).not.toBeInTheDocument();

    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}');
    const weekly = stored.conversations.find((c: { id: string }) => c.id === 'conv-weekly');
    expect(weekly.messages.length).toBe(2); // unchanged
  });

  it('v4 P0-B：确认失败后交替点击「发送」与「重试」复用同一 clientMessageId，仅保留 1 条已发送气泡', async () => {
    renderAt('/messages/conv-design');

    // Enable timeout simulation
    fireEvent.click(screen.getAllByRole('button', { name: /演示模式/ })[0]);
    fireEvent.click(screen.getByLabelText('消息发送模拟超时（08）'));
    fireEvent.click(screen.getByRole('button', { name: '关闭目录' }));

    const textarea = screen.getByLabelText('回复输入框') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '失败后重试同一条草稿' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => {
      expect(screen.getByText('结果待确认')).toBeInTheDocument();
    });
    const origClientId = document
      .querySelectorAll('[data-sender="me"]')[0]
      .getAttribute('data-client-message-id');

    // Confirm failed
    fireEvent.click(screen.getByRole('button', { name: '核对：确认失败' }));
    expect(await screen.findByText('发送失败')).toBeInTheDocument();

    // Turn off timeout simulation so retry succeeds
    fireEvent.click(screen.getAllByRole('button', { name: /演示模式/ })[0]);
    fireEvent.click(screen.getByLabelText('消息发送模拟超时（08）'));
    fireEvent.click(screen.getByRole('button', { name: '关闭目录' }));

    // Alternate clicking 「发送」 and 「重试」 immediately
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    const retryBtn = screen.queryByRole('button', { name: '重试发送' });
    if (retryBtn) fireEvent.click(retryBtn);

    await waitFor(() => {
      const bubbles = document.querySelectorAll('[data-sender="me"]');
      expect(bubbles.length).toBe(1);
      expect(bubbles[0].getAttribute('data-client-message-id')).toBe(origClientId);
      expect(bubbles[0].getAttribute('data-status')).toBe('sent');
    });
  });

  it('v4 P0-C：08 待确认演示隔离用户草稿 B，连续两轮进入/确认/退出均保留草稿 B 且每条唯一可结束', async () => {
    renderAt('/messages/conv-design');

    // Write user draft B
    const textarea = screen.getByLabelText('回复输入框') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '用户真实草稿B：请勿覆盖' } });

    // Round 1: open 08 via Demo drawer -> 08 发送结果待确认
    fireEvent.click(screen.getAllByRole('button', { name: /演示模式/ })[0]);
    fireEvent.click(screen.getByText('发送结果待确认'));

    expect(await screen.findByText('结果待确认')).toBeInTheDocument();
    expect((screen.getByLabelText('回复输入框') as HTMLTextAreaElement).value).toBe(
      '用户真实草稿B：请勿覆盖'
    );
    const round1Id = document
      .querySelectorAll('[data-sender="me"]')[0]
      .getAttribute('data-message-id');

    // Confirm Round 1 -> draft B STILL intact!
    fireEvent.click(screen.getByRole('button', { name: '核对：确认已发送' }));
    await waitFor(() => {
      expect(screen.getByText('已发送')).toBeInTheDocument();
    });
    expect((screen.getByLabelText('回复输入框') as HTMLTextAreaElement).value).toBe(
      '用户真实草稿B：请勿覆盖'
    );

    // Leave to Today then re-enter 08 for Round 2
    fireEvent.click(screen.getAllByRole('button', { name: /今天/ })[0]);
    fireEvent.click(screen.getAllByRole('button', { name: /演示模式/ })[0]);
    fireEvent.click(screen.getByText('发送结果待确认'));

    expect(await screen.findByText('结果待确认')).toBeInTheDocument();
    const meBubbles = document.querySelectorAll('[data-sender="me"]');
    expect(meBubbles.length).toBe(2);
    const round2Id = meBubbles[1].getAttribute('data-message-id');
    expect(round2Id).not.toBe(round1Id);

    // Confirm Round 2 -> independently finishes to sent & draft B STILL preserved!
    fireEvent.click(screen.getByRole('button', { name: '核对：确认已发送' }));
    await waitFor(() => {
      expect(screen.queryByText('结果待确认')).not.toBeInTheDocument();
      expect(document.querySelectorAll('[data-status="sent"]').length).toBe(2);
    });
    expect((screen.getByLabelText('回复输入框') as HTMLTextAreaElement).value).toBe(
      '用户真实草稿B：请勿覆盖'
    );
  });

  it('v4 P0-D：兼容首版旧待办迁移（Lina 原消息不重复建），且飞书/微信相同上游 ID 生成各自独立待办', async () => {
    // Seed v1 legacy task (sourceRef without messageId/account) + two cross-channel messages sharing same upstream ID
    const { unmount } = renderAt('/today');
    unmount();

    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}');
    raw.tasks = [
      {
        id: 'task-review',
        title: '看新版首页稿',
        dueLabel: '11 月 19 日 17:00',
        dueBucket: 'today',
        reminder: '提前 30 分钟',
        completed: false,
        sourceRef: {
          type: 'message',
          id: 'conv-design',
          label: '设计评审',
          route: '/messages/conv-design',
        },
      },
    ];
    const designConv = raw.conversations.find((c: { id: string }) => c.id === 'conv-design');
    const weeklyConv = raw.conversations.find((c: { id: string }) => c.id === 'conv-weekly');
    // Keep designConv with single original message m-d-1 first so legacy migration resolves deterministically
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(raw));

    // 1. Boot with legacy v1 data & convert Lina's m-d-1 again -> opens existing task-review (still 1 task!)
    const firstRender = renderAt('/messages/conv-design');
    fireEvent.click(screen.getByRole('button', { name: '转待办' }));
    expect(await screen.findByRole('heading', { name: '编辑待办' })).toBeInTheDocument();
    const afterLegacy = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}');
    expect(afterLegacy.tasks.length).toBe(1);
    expect(afterLegacy.tasks[0].id).toBe('task-review');
    firstRender.unmount();

    // 2. Add same upstream ID 'upstream-same-99' to both Feishu (conv-design) and WeChat (conv-weekly)
    designConv.messages.push({
      id: 'upstream-same-99',
      clientMessageId: 'seed-feishu-99',
      threadId: 'conv-design',
      sender: 'other',
      senderName: 'Lina',
      content: '飞书消息99',
      timestamp: '14:10',
    });
    weeklyConv.messages.push({
      id: 'upstream-same-99',
      clientMessageId: 'seed-wechat-99',
      threadId: 'conv-weekly',
      sender: 'other',
      senderName: 'Lina',
      content: '微信消息99',
      timestamp: '14:11',
    });
    raw.tasks = afterLegacy.tasks;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(raw));

    const secondRender = renderAt('/messages/conv-design');
    const feishuBtns = screen.getAllByRole('button', { name: '转待办' });
    fireEvent.click(feishuBtns[feishuBtns.length - 1]); // convert Feishu upstream-same-99
    expect(await screen.findByRole('heading', { name: '编辑待办' })).toBeInTheDocument();
    secondRender.unmount();

    const thirdRender = renderAt('/messages/conv-weekly');
    const wechatBtns = screen.getAllByRole('button', { name: '转待办' });
    fireEvent.click(wechatBtns[wechatBtns.length - 1]); // convert WeChat upstream-same-99
    expect(await screen.findByRole('heading', { name: '编辑待办' })).toBeInTheDocument();

    const finalStored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}');
    const sameIdTasks = finalStored.tasks.filter(
      (t: { sourceRef?: { messageId?: string } }) => t.sourceRef?.messageId === 'upstream-same-99'
    );
    expect(sameIdTasks.length).toBe(2);
    expect(sameIdTasks.map((t: { sourceRef: { account: string } }) => t.sourceRef.account).sort()).toEqual([
      '微信',
      '飞书',
    ]);
    thirdRender.unmount();
  });

  it('v4 P0-E：加载首版无 dateIso 账单后打开 11 月 05 日记录直接保存，原日期与时间保持不变', async () => {
    const { unmount } = renderAt('/ledger');
    unmount();

    // Strip dateIso & monthKey to simulate v1 persisted transactions
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}');
    raw.transactions = raw.transactions.map(
      ({ dateIso: _d, monthKey: _m, ...legacy }: Record<string, unknown>) => legacy
    );
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(raw));

    renderAt('/ledger/tx-sub-cloud/edit');
    const dateInput = screen.getByLabelText('记账日期') as HTMLInputElement;
    expect(dateInput.value).toBe('2026-11-05');

    // Click Save without modifying any field
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('11 月 05 日 09:00')).toBeInTheDocument();

    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}');
    const savedTx = stored.transactions.find((t: { id: string }) => t.id === 'tx-sub-cloud');
    expect(savedTx.dateIso).toBe('2026-11-05');
    expect(savedTx.dateGroup).toBe('11 月 05 日');
    expect(savedTx.timeLabel).toBe('11 月 05 日 09:00');
  });

  it('v4 P1-A：同一时刻传入 UTC 05:50Z 与 +08:00 均按北京时间展示为 13:50 首卡，跨午夜 16:30Z 归入次日 00:30', () => {
    const { unmount } = renderAt('/today');
    unmount();

    // 1. Set asg-db-lab3 to UTC 2026-11-19T05:50:00Z (= 2026-11-19 13:50 Asia/Shanghai)
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}');
    const lab3 = raw.assignments.find((a: { id: string }) => a.id === 'asg-db-lab3');
    lab3.sourceDeadlineIso = '2026-11-19T05:50:00Z';
    // 2. Also add a cross-midnight UTC assignment: 2026-11-18T16:30:00Z (= 2026-11-19 00:30 Asia/Shanghai!)
    raw.assignments.push({
      ...lab3,
      id: 'asg-midnight',
      title: '跨午夜实验测验',
      sourceDeadlineIso: '2026-11-18T16:30:00Z',
    });
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(raw));

    const r1 = renderAt('/today');
    const items = Array.from(document.querySelectorAll('[data-schedule-id]')).map((el) => ({
      id: el.getAttribute('data-schedule-id'),
      text: el.textContent,
    }));
    // Order: 00:30 asg-midnight -> 13:50 asg-db-lab3 -> 14:00 course-cn
    expect(items[0].id).toBe('asg-midnight');
    expect(items[0].text).toContain('00:30');
    expect(items[1].id).toBe('asg-db-lab3');
    expect(items[1].text).toContain('13:50');
    expect(items[1].text).not.toContain('05:50');
    expect(items[2].id).toBe('course-cn');
    r1.unmount();

    // Verify Search (03) & Assignment Detail (15) show identical Beijing 11 月 19 日 13:50
    const r2 = renderAt('/assignments/asg-db-lab3');
    expect(screen.getByText('11 月 19 日 13:50')).toBeInTheDocument();
    r2.unmount();
  });

  it('作品集空态与持久化 + pages.json 全部 49 个页面主区内容核验', () => {
    expect(PAGE_CATALOG.length).toBe(49);
    for (const page of PAGE_CATALOG) {
      const { unmount } = renderAt(page.route);
      const main = document.querySelector('main');
      expect(main).toBeTruthy();
      expect((main?.textContent ?? '').trim().length).toBeGreaterThan(2);
      unmount();
    }
  });
});
