/**
 * Messages, mail, inbox and tasks for the 2026-11-19 demo (from frontend/src/data/seedData.ts).
 * Times follow the confirmed 06 master screen even where they are later than 13:40.
 */
import type { AppContext } from '../context.js';
import { newId } from '../platform/ids.js';
import { ingestInbound } from '../modules/messaging/service.js';
import { insertMail } from '../modules/mail/routes.js';
import { upsertInboxItem } from '../modules/inbox/projection.js';
import { taskFromSource } from '../modules/tasks/service.js';
import { DEMO_IDS } from './ids.js';

const at = (iso: string) => Date.parse(iso);
const D = '2026-11-19T';

const CONVERSATIONS = [
  { id: 'conv_weekly', conn: DEMO_IDS.conn.wechat, title: '产品周会群', type: 'group', char: '产', color: '#91AB8B', unread: 3, mention: 0, attention: 1, event: null,
    msgs: [['周明', '大家下午的周会材料可以提前传到共享文档。', `${D}14:15:00+08:00`], ['Lina', '下午三点改到 3 号会议室', `${D}14:32:00+08:00`]] },
  { id: 'conv_infra', conn: DEMO_IDS.conn.wechat, title: 'Infra 值班', type: 'group', char: 'I', color: '#7E98AD', unread: 0, mention: 0, attention: 1, event: 'evt_api_gateway',
    msgs: [['监控播报', '告警触发：api-gateway p99 延迟超过阈值（峰值 1.82 s）', `${D}14:08:00+08:00`], ['监控播报', '告警已恢复：api-gateway p99 延迟（当前 146 ms）', `${D}14:20:00+08:00`]] },
  { id: 'conv_design', conn: DEMO_IDS.conn.feishu, title: '设计评审', type: 'group', char: '设', color: '#A799C7', unread: 1, mention: 1, attention: 1, event: null,
    msgs: [['Lina', '@你 新版首页稿看一下', `${D}13:58:00+08:00`]] },
  { id: 'conv_mom', conn: DEMO_IDS.conn.wechat, title: '妈妈', type: 'direct', char: '妈', color: '#C39191', unread: 0, mention: 0, attention: 1, event: null,
    msgs: [['妈妈', '[语音] 0:12（转文字：降温了记得加件外套，周末回不回来吃饭？）', `${D}12:05:00+08:00`]] },
  { id: 'conv_kevin', conn: DEMO_IDS.conn.wechat, title: 'Kevin Zhang', type: 'direct', char: 'K', color: '#BDB094', unread: 0, mention: 0, attention: 1, event: null,
    msgs: [['Kevin Zhang', '合同我晚点发你', '2026-11-18T19:40:00+08:00']] },
  { id: 'conv_family', conn: DEMO_IDS.conn.wechat, title: '家庭群', type: 'group', char: '家', color: '#91AB8B', unread: 0, mention: 0, attention: 1, event: null,
    msgs: [['爸爸', '周末回来吃饭吗', '2026-11-18T18:10:00+08:00']] },
  { id: 'conv_bot', conn: DEMO_IDS.conn.feishu, title: '飞书机器人', type: 'bot', char: '飞', color: '#8A9EB8', unread: 0, mention: 0, attention: 1, event: null,
    msgs: [['飞书机器人', '今日日程：3 个会议（14:00 计算机网络 · 15:00 产品周会 · 17:00 设计评审反馈）', '2026-11-18T21:00:00+08:00']] },
  { id: 'conv_course_notice', conn: DEMO_IDS.conn.wechat, title: '计科课程通知群', type: 'group', char: '课', color: '#99A89C', unread: 0, mention: 0, attention: 0, event: null,
    msgs: [['学习委员', '教务通知：第 13 周实验机房开放时间表已更新。', '2026-11-17T09:00:00+08:00']] },
] as const;

export async function seedComms(ctx: AppContext, ownerId: string): Promise<void> {
  ctx.db.tx(() => {
    const now = Date.now();
    const msgIds: Record<string, string[]> = {};
    for (const c of CONVERSATIONS) {
      ctx.db.run(
        `INSERT INTO conversations (id, owner_id, connection_id, external_id, title, chat_type, avatar_char, avatar_color, linked_event_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [c.id, ownerId, c.conn, `ext-${c.id}`, c.title, c.type, c.char, c.color, c.event, now, now],
      );
      msgIds[c.id] = c.msgs.map(([author, text, sentAt], i) =>
        ingestInbound(ctx, ownerId, c.conn, {
          conversationExternalId: `ext-${c.id}`,
          externalId: `ext-${c.id}-${i + 1}`,
          authorName: author,
          text,
          sentAt: at(sentAt),
          mentionsMe: c.mention === 1,
          linkedEventId: c.event ?? undefined,
        }).messageId,
      );
      ctx.db.run('UPDATE conversations SET unread_count = ?, mentions_me = ?, needs_attention = ? WHERE id = ?', [c.unread, c.mention, c.attention, c.id]);
    }
    ctx.db.run('INSERT INTO drafts (conversation_id, owner_id, text, version, updated_at) VALUES (?, ?, ?, 1, ?)', [
      'conv_design', ownerId, '收到，我下午看完给你反馈。', now,
    ]);

    const lab3 = ctx.db.get<{ id: string }>(`SELECT id FROM assignments WHERE external_id = 'lms-a-db-lab3'`)!.id;
    const netReport = ctx.db.get<{ id: string }>(`SELECT id FROM assignments WHERE external_id = 'lms-a-net-report'`)!.id;
    const gmail = { id: DEMO_IDS.conn.gmail, provider: 'gmail' };
    const mailLab3 = insertMail(ctx, ownerId, gmail, {
      externalId: 'gm-lab3', fromName: '课程助教', fromEmail: 'ta-db@demo.szu.example', subject: '实验提交说明',
      preview: '请在畅课提交数据库实验三，附上实验记录。',
      body: '各位同学：\n\n请在畅课提交数据库实验三，附上实验记录与索引测试截图。本次截止时间为北京时间 11 月 19 日 23:59（已由原截止 11 月 17 日延期调整）。\n\n如遇平台提交问题，请提前截图留存并邮件联系助教。',
      receivedAt: at(`${D}10:24:00+08:00`), unread: true, attachments: [{ name: '实验说明.pdf', size: '1.2 MB' }], linkedAssignmentId: lab3,
    });
    const mailUpdate = insertMail(ctx, ownerId, gmail, {
      externalId: 'gm-course-update', fromName: '数据库系统课程组', fromEmail: 'db-course@demo.szu.example', subject: '课程资料已更新',
      preview: '第 12 周 B+ 树与事务隔离级别讲义已上传至畅课。',
      body: '同学你好：\n\n第 12 周讲义《B+ 树索引与事务隔离级别》及课堂演示 SQL 已更新，课前可预览实验三相关章节。',
      receivedAt: at(`${D}09:10:00+08:00`), unread: true, attachments: [{ name: 'Week12-BPlusTree.pdf', size: '3.4 MB' }], linkedAssignmentId: lab3,
    });
    insertMail(ctx, ownerId, { id: DEMO_IDS.conn.qqmail, provider: 'qqmail' }, {
      externalId: 'qq-reading', fromName: '技术周刊', fromEmail: 'digest@techweekly.example', subject: '本周阅读清单',
      preview: '精选文章：从零实现 BPE、现代分词器原理与数据库索引实践。',
      body: '本周精选技术长文与视频推荐：\n1. 从零实现 BPE（附 Python 最小示例）\n2. 分词器可视化讲解（哔哩哔哩）\n3. 数据库索引性能调优实战笔记',
      receivedAt: at('2026-11-18T20:15:00+08:00'), unread: false, attachments: [],
    });
    insertMail(ctx, ownerId, { id: DEMO_IDS.conn.netease, provider: 'netease' }, {
      externalId: '163-billing', fromName: '云服务账单通知', fromEmail: 'billing@cloud.example', subject: '月度账单与续费提醒',
      preview: '您的云存储服务将于 11 月 25 日到期，续费金额 ¥12.00。',
      body: '您好，您的个人云存储套餐（¥12.00 / 月）将在 11 月 25 日进入下一周期。本邮件仅作提醒，Stone House 不会代您扣款。',
      receivedAt: at('2026-11-17T08:30:00+08:00'), unread: false, attachments: [],
    });
    const designMsg = msgIds.conv_design![0]!;
    // Task converted earlier from the 设计评审 message (so converting again returns it).
    const review = taskFromSource(ctx, ownerId, {
      source: { type: 'message', id: designMsg }, title: '看新版首页稿', dueAt: `${D}17:00:00+08:00`, reminderOffsetMinutes: 30,
    }).task;
    ctx.db.run('UPDATE tasks SET notes = ? WHERE id = ?', ['核对桌面与 iPhone 首屏层级和回复入口。', review.id]);
    taskFromSource(ctx, ownerId, {
      source: { type: 'assignment', id: netReport }, title: '提交网络实验报告草稿', dueAt: '2026-11-20T18:00:00+08:00', reminderOffsetMinutes: 120,
    });
    for (const [title, due, done, notes] of [
      ['整理课堂笔记', `${D}21:00:00+08:00`, 0, '补充计算机网络第 12 周 TCP 拥塞控制推导。'],
      ['复查实验数据', `${D}18:00:00+08:00`, 1, '核对索引查询耗时与实验截图。'],
    ] as const) {
      const id = newId('tsk');
      ctx.db.run(
        `INSERT INTO tasks (id, owner_id, title, notes, due_at, reminder_offset_minutes, completed, completed_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, ownerId, title, notes, at(due), done ? null : 30, done, done ? at(`${D}13:10:00+08:00`) : null, now, now],
      );
      ctx.search.upsert(ownerId, 'task', id, title, notes);
    }

    upsertInboxItem(ctx, ownerId, { type: 'message', id: designMsg }, {
      title: '设计评审 · @我 新版首页稿看一下', subtitle: '团队协作 · 飞书群聊',
      bodyPreview: '新版首页的设计稿已更新，主要调整了信息层级和导航，请抽空看一下并给出评审意见。', attachmentLabel: '新版首页设计稿',
      receivedAt: at(`${D}13:28:00+08:00`),
    });
    upsertInboxItem(ctx, ownerId, { type: 'email', id: mailLab3 }, {
      title: '实验提交说明 · Gmail', subtitle: '课程助教 · Gmail',
      bodyPreview: '请在畅课提交数据库实验三，附上实验记录与索引测试截图。本次截止时间为北京时间 11 月 19 日 23:59。',
      attachmentLabel: '实验说明.pdf', receivedAt: at(`${D}10:24:00+08:00`),
    });
    upsertInboxItem(ctx, ownerId, { type: 'email', id: mailUpdate }, {
      title: '课程资料已更新 · Gmail', subtitle: '邮件 · Gmail',
      bodyPreview: '第 12 周 B+ 树索引与事务隔离级别讲义已上传，建议配合数据库实验三阅读。', attachmentLabel: 'Week12-BPlusTree.pdf',
      receivedAt: at(`${D}09:10:00+08:00`),
    });
  });
}
