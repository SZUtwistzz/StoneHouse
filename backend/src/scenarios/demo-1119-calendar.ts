/**
 * 日程 demo for the 2026-11-19 week (all data fictional). Kept off Thursday 11-19 so the
 * 13:40 / 13:50「今天」acceptance timeline stays courses + deadlines only.
 */
import type { AppContext } from '../context.js';
import { createEvent, listCategories } from '../modules/calendar/service.js';

export function seedCalendar(ctx: AppContext, ownerId: string): void {
  const cat = Object.fromEntries(listCategories(ctx, ownerId).map((c) => [c.name, c.id]));
  const add = (input: Parameters<typeof createEvent>[2]) => createEvent(ctx, ownerId, input);
  add({ title: '健身', categoryId: cat['健身']!, location: '南区健身房', notes: '', allDay: false, date: '2026-09-07', start: '07:00', end: '08:00',
    recurrence: { freq: 'weekly', weekdays: [1, 3, 5] } });
  add({ title: '图书馆自习', categoryId: cat['学习']!, location: '图书馆 3F', notes: '复习计算机网络与数据库', allDay: false, date: '2026-09-08', start: '19:30', end: '21:30',
    recurrence: { freq: 'weekly', weekdays: [2, 6] } });
  add({ title: '机器学习小组讨论', categoryId: cat['学习']!, location: '科技楼 402', notes: '', allDay: false, date: '2026-11-17', start: '11:00', end: '12:00',
    recurrence: { freq: 'none' } });
  add({ title: '和室友聚餐', categoryId: cat['社交']!, location: '西丽', notes: '', allDay: false, date: '2026-11-20', start: '18:30', end: '20:00',
    recurrence: { freq: 'none' } });
  add({ title: '社团例会', categoryId: cat['社交']!, location: '学生活动中心', notes: '', allDay: false, date: '2026-11-21', start: '15:00', end: '16:30',
    recurrence: { freq: 'none' } });
  add({ title: '回家', categoryId: cat['生活']!, location: '', notes: '', allDay: true, date: '2026-11-28', endDate: '2026-11-29',
    recurrence: { freq: 'none' } });
}
