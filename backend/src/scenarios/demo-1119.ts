/**
 * Isolated demo scenario「2026-11-19 周四 13:40」, transcribed from frontend/src/data/seedData.ts.
 * All names, messages and numbers are fictional.
 *
 * Campus data is NOT inserted directly: the scenario writes the mock 畅课 *remote* state and
 * runs the real sync engine at the moments the story needs (first sync 11-17, teacher
 * postpones 实验三 11-19 11:47, partial sync 12:40). So the demo exercises exactly the code
 * path that real data will take, and「截止已调整」is a genuine sync-detected change.
 */
import type { AppContext } from '../context.js';
import { newId } from '../platform/ids.js';
import { setOwnerPassword } from '../modules/auth/routes.js';
import { nameKey } from '../modules/campus/courses.js';
import { syncLmsConnection } from '../modules/campus/sync.js';
import { parseHHmm } from '../platform/time.js';
import type { MockLmsConfig } from '../connectors/mock/lms.js';
import { seedComms } from './demo-1119-comms.js';
import { seedLife } from './demo-1119-life.js';
import { seedFootprints } from './demo-1119-footprints.js';
import { seedCalendar } from './demo-1119-calendar.js';
import { DEMO_IDS } from './ids.js';

export { DEMO_IDS };

export const DEMO_PASSWORD = 'stonehouse-demo';
export const DEMO_NOW = Date.parse('2026-11-19T13:40:00+08:00');
const at = (iso: string) => Date.parse(iso);


/** The file used on page 17. Contains 计算机网络 (duplicate) + 4 new courses. */
export const AUTUMN_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Stone House Demo//Timetable//ZH',
  'X-WR-CALNAME:2026 秋季',
  ...[
    ['计算机网络', '20260903T140000', '20260903T153500', 'N203', '林老师', '第 5–6 节'],
    ['操作系统', '20260902T101000', '20260902T114500', 'N201', '王老师', '第 3–4 节'],
    ['软件工程', '20260904T140000', '20260904T153500', 'N307', '赵老师', '第 5–6 节'],
    ['编译原理', '20260901T140000', '20260901T153500', 'N305', '周老师', '第 5–6 节'],
    ['概率统计', '20260904T090000', '20260904T105000', 'N208', '吴老师', '第 1–2 节'],
  ].flatMap(([name, start, end, room, teacher, section], i) => [
    'BEGIN:VEVENT',
    `UID:demo-${i}@stonehouse.example`,
    `SUMMARY:${name}`,
    `DTSTART;TZID=Asia/Shanghai:${start}`,
    `DTEND;TZID=Asia/Shanghai:${end}`,
    'RRULE:FREQ=WEEKLY;COUNT=16',
    `LOCATION:${room}`,
    `DESCRIPTION:教师：${teacher}\\n节次：${section}`,
    'END:VEVENT',
  ]),
  'END:VCALENDAR',
  '',
].join('\r\n');

const CONNECTIONS = [
  { id: DEMO_IDS.conn.wechat, provider: 'wechat', category: 'chat', name: '微信', adapter: 'mock-chat', status: 'ok', read: 1, send: 1,
    readScope: '读取消息（演示）', replyScope: '本人回复（待真机验证）', note: '示例状态正常；真实个人号需完成设备端收发往返验证。', lastSuccess: '2026-11-19T13:40:00+08:00' },
  { id: DEMO_IDS.conn.qq, provider: 'qq', category: 'chat', name: 'QQ', adapter: 'mock-chat', status: 'unverified', read: 1, send: 0,
    readScope: '读取消息（待验证）', replyScope: '本人回复（待验证）', note: 'QQ 聊天与 QQ 邮箱独立管理；个人号回复能力需单独验证。', lastSuccess: null },
  { id: DEMO_IDS.conn.feishu, provider: 'feishu', category: 'chat', name: '飞书', adapter: 'mock-chat', status: 'ok', read: 1, send: 1,
    readScope: '读取消息', replyScope: '以本人身份回复', note: '支持单聊与群聊原会话回复演示；真实接入需核对租户与用户 OAuth 授权。', lastSuccess: '2026-11-19T13:39:51+08:00' },
  { id: DEMO_IDS.conn.gmail, provider: 'gmail', category: 'email', name: 'Gmail', adapter: 'mock-mail', status: 'ok', read: 1, send: 1,
    readScope: '读取邮件', replyScope: '写入回复', note: '已聚合至多账号邮箱与收件箱。', lastSuccess: '2026-11-19T11:47:00+08:00' },
  { id: DEMO_IDS.conn.qqmail, provider: 'qqmail', category: 'email', name: 'QQ 邮箱', adapter: 'mock-mail', status: 'ok', read: 1, send: 1,
    readScope: '读取邮件', replyScope: '写入回复', note: '独立于 QQ 聊天账号。', lastSuccess: '2026-11-19T11:47:00+08:00' },
  { id: DEMO_IDS.conn.netease, provider: 'netease', category: 'email', name: '网易邮箱', adapter: 'mock-mail', status: 'ok', read: 1, send: 0,
    readScope: '读取邮件', replyScope: '仅读（只读授权）', note: '用于账单与通知聚合。', lastSuccess: '2026-11-18T22:03:00+08:00' },
  { id: DEMO_IDS.conn.changke, provider: 'changke', category: 'campus', name: '深圳大学畅课', adapter: 'mock-lms', status: 'ok', read: 1, send: 0,
    readScope: '读取课程与作业', replyScope: '只读来源', note: '「机器学习」课程本次未获取最新作业，已保留最近缓存；点击重新授权可恢复演示同步。', lastSuccess: null },
  { id: DEMO_IDS.conn.github, provider: 'github', category: 'code', name: 'GitHub', adapter: 'none', status: 'disconnected', read: 0, send: 0,
    readScope: '可选授权（由本人主动连接）', replyScope: '仅读取公开仓库', note: '作品集初始为空，所有条目均由你手动添加或主动授权后挑选。', lastSuccess: null },
] as const;

const LMS_COURSES = [
  { externalCourseId: 'lms-db', name: '数据库系统' },
  { externalCourseId: 'lms-cn', name: '计算机网络' },
  { externalCourseId: 'lms-os', name: '操作系统' },
  { externalCourseId: 'lms-compiler', name: '编译原理' },
  { externalCourseId: 'lms-se', name: '软件工程' },
  { externalCourseId: 'lms-ml', name: '机器学习' },
];

const LMS_URL = 'https://lms.szu.edu.cn/';
const LMS_ASSIGNMENTS = [
  { id: 'lms-a-db-lab3', course: 'lms-db', courseName: '数据库系统', title: '数据库实验三', deadline: '2026-11-17T23:59:00+08:00', status: 'pending',
    description: '基于课程所学的关系型数据库，完成指定的实验内容，包括数据库设计、数据表创建、B+ 树索引性能对比、数据查询与事务操作，并在畅课提交实验报告与 SQL 脚本。',
    attachments: [{ name: '实验要求.pdf', size: '1.2 MB' }, { name: '实验数据.zip', size: '4.8 MB' }], reminder: 120 },
  { id: 'lms-a-net-report', course: 'lms-cn', courseName: '计算机网络', title: '网络实验报告', deadline: '2026-11-20T20:00:00+08:00', status: 'pending',
    description: '使用 Wireshark 抓取 TCP 三次握手、拥塞控制与 HTTP/2 多路复用报文，整理分析图表并回答思考题。',
    attachments: [{ name: 'Wireshark抓包模板.docx', size: '420 KB' }], reminder: 180 },
  { id: 'lms-a-os-lab2', course: 'lms-os', courseName: '操作系统', title: '操作系统实验二', deadline: '2026-11-22T23:59:00+08:00', status: 'pending',
    description: '实现用户态线程池与读写锁，完成高并发场景下的死锁检测实验记录。', attachments: [{ name: 'os-lab2-starter.tar.gz', size: '860 KB' }], reminder: 1440 },
  { id: 'lms-a-compiler-4', course: 'lms-compiler', courseName: '编译原理', title: '编译原理作业四', deadline: '2026-11-24T23:59:00+08:00', status: 'pending',
    description: '构造给定文法的 LR(1) 分析表，提交语法树推导过程。', attachments: [], reminder: 1440 },
  { id: 'lms-a-se-group', course: 'lms-se', courseName: '软件工程', title: '软件工程小组报告', deadline: null, status: 'submitted',
    description: '提交课程项目迭代一的架构评审文档与演示材料，具体答辩日期另行通知。', attachments: [], reminder: null },
  { id: 'lms-a-ml-5', course: 'lms-ml', courseName: '机器学习', title: '机器学习作业五', deadline: '2026-11-26T23:59:00+08:00', status: 'pending',
    description: '实现逻辑回归与 softmax 分类器，在给定数据集上比较正则化效果。', attachments: [], reminder: 1440 },
] as const;

/** Removes every row (dev/test databases only). */
export function wipeAll(ctx: AppContext): void {
  const tables = ctx.db
    .all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_index_%' AND name <> 'schema_migrations'`)
    .map((t) => t.name);
  ctx.db.exec('PRAGMA foreign_keys = OFF');
  try {
    ctx.db.tx(() => {
      for (const t of tables) ctx.db.exec(`DELETE FROM "${t}"`);
    });
  } finally {
    ctx.db.exec('PRAGMA foreign_keys = ON');
  }
}

export interface ScenarioStep {
  (ctx: AppContext, ownerId: string): Promise<void> | void;
}

/** Later modules (messaging, inbox, tasks …) append their own seed steps. */
export const extraSeedSteps: ScenarioStep[] = [];

export async function seedDemo1119(ctx: AppContext): Promise<{ ownerId: string }> {
  wipeAll(ctx);
  const ownerId = DEMO_IDS.owner;
  const now = Date.now();

  ctx.db.tx(() => {
    ctx.db.run('INSERT INTO owners (id, display_name, created_at) VALUES (?, ?, ?)', [ownerId, '演示用户', now]);
    ctx.db.run('INSERT INTO terms (id, owner_id, name, week1_monday, weeks_count, is_current) VALUES (?, ?, ?, ?, ?, 1)', [
      DEMO_IDS.term, ownerId, '2026 秋季', '2026-08-31', 18,
    ]);

    for (const c of CONNECTIONS) {
      const config: MockLmsConfig | Record<string, never> = c.provider === 'changke' ? { courses: LMS_COURSES } : {};
      ctx.db.run(
        `INSERT INTO connections (id, owner_id, provider, category, display_name, external_account_id, adapter, status, can_read, can_send_as_self,
           read_scope, reply_scope, note, last_success_at, config, is_demo, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [c.id, ownerId, c.provider, c.category, c.name, `demo-${c.provider}`, c.adapter, c.status, c.read, c.send, c.readScope, c.replyScope,
          c.note, c.lastSuccess ? at(c.lastSuccess) : null, JSON.stringify(config), now, now],
      );
    }

    // Timetable before the page-17 import: three courses entered earlier (demo origin).
    const courses = [
      { id: DEMO_IDS.course.cn, name: '计算机网络', short: '计网', teacher: '林老师', day: 4, start: '14:00', end: '15:35', section: '第 5–6 节', reminder: 20 },
      { id: DEMO_IDS.course.db, name: '数据库系统', short: '数据库', teacher: '李老师', day: 1, start: '15:00', end: '16:50', section: '第 7–8 节', reminder: 15 },
      { id: DEMO_IDS.course.ml, name: '机器学习', short: '机学', teacher: '陈老师', day: 2, start: '09:00', end: '10:50', section: '第 1–2 节', reminder: 15 },
    ];
    for (const c of courses) {
      ctx.db.run(
        `INSERT INTO courses (id, owner_id, term_id, name, name_key, short_name, teacher, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'demo', ?, ?)`,
        [c.id, ownerId, DEMO_IDS.term, c.name, nameKey(c.name), c.short, c.teacher, now, now],
      );
      ctx.db.run(
        `INSERT INTO course_meetings (id, owner_id, course_id, weekday, start_min, end_min, room, week_from, week_to, parity, section_label)
         VALUES (?, ?, ?, ?, ?, ?, 'N203', 1, 16, 'every', ?)`,
        [newId('mtg'), ownerId, c.id, c.day, parseHHmm(c.start), parseHHmm(c.end), c.section],
      );
      ctx.db.run('INSERT INTO course_personal (course_id, owner_id, reminder_minutes, version, updated_at) VALUES (?, ?, ?, 1, ?)', [c.id, ownerId, c.reminder, now]);
      ctx.search.upsert(ownerId, 'course', c.id, c.name, `${c.teacher} N203`);
    }

    for (const a of LMS_ASSIGNMENTS) {
      ctx.db.run(
        `INSERT INTO mock_lms_assignments (connection_id, external_id, owner_id, external_course_id, course_name, title, description, deadline_at,
           deadline_precision, platform_status, attachments, source_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [DEMO_IDS.conn.changke, a.id, ownerId, a.course, a.courseName, a.title, a.description, a.deadline ? at(a.deadline) : null,
          a.deadline ? 'datetime' : 'none', a.status, JSON.stringify(a.attachments), LMS_URL],
      );
    }
  });

  // 11-17 09:00 first full sync.
  ctx.clock.pin(at('2026-11-17T09:00:00+08:00'));
  await syncLmsConnection(ctx, ownerId, DEMO_IDS.conn.changke, 'scenario');
  // Personal reminders as the owner set them (separate from source facts).
  ctx.db.tx(() => {
    for (const a of LMS_ASSIGNMENTS) {
      ctx.db.run(
        `UPDATE assignment_personal SET reminder_offset_minutes = ?, handled = ? WHERE assignment_id = (SELECT id FROM assignments WHERE external_id = ?)`,
        [a.reminder, a.status === 'submitted' ? 1 : 0, a.id],
      );
    }
  });

  // 11-19 11:47 teacher postpones 实验三 to 11-19 23:59 → detected by sync.
  ctx.db.run('UPDATE mock_lms_assignments SET deadline_at = ? WHERE external_id = ?', [at('2026-11-19T23:59:00+08:00'), 'lms-a-db-lab3']);
  ctx.clock.pin(at('2026-11-19T11:47:00+08:00'));
  await syncLmsConnection(ctx, ownerId, DEMO_IDS.conn.changke, 'scenario');

  // 12:40 「机器学习」needs per-course re-authorisation → partial sync, cache kept.
  ctx.db.run(`UPDATE connections SET config = ? WHERE id = ?`, [
    JSON.stringify({ courses: LMS_COURSES, failScopes: ['lms-ml'], failMode: 'auth' } satisfies MockLmsConfig),
    DEMO_IDS.conn.changke,
  ]);
  ctx.clock.pin(at('2026-11-19T12:40:00+08:00'));
  await syncLmsConnection(ctx, ownerId, DEMO_IDS.conn.changke, 'scenario');

  ctx.clock.pin(DEMO_NOW);
  await seedComms(ctx, ownerId);
  await seedLife(ctx, ownerId);
  seedFootprints(ctx, ownerId);
  seedCalendar(ctx, ownerId);
  for (const step of extraSeedSteps) await step(ctx, ownerId);
  await setOwnerPassword(ctx, ownerId, DEMO_PASSWORD);
  return { ownerId };
}
