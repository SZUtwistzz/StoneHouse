/**
 * Opt-in visual acceptance data for the subscription and finance charts (local simulation only).
 * Never part of seedDemo1119: the scenario's ¥142.00 / ¥22.00 facts stay intact for tests.
 * Run with `npm --prefix backend run seed:finance-showcase`. All data fictional and deterministic.
 */
import type { AppContext } from '../context.js';
import { insertTransaction } from '../modules/ledger/routes.js';
import { insertSubscription } from '../modules/ledger/subscriptions.js';
import { addDays, bjParts } from '../platform/time.js';

export const SHOWCASE_NOTE = '本机视觉验收数据';

const SUBSCRIPTIONS = [
  { name: '视频会员', amountCents: 2500, cycle: 'monthly', nextRenewalDate: '2026-11-21', category: '影音会员', reminderDays: 1 },
  { name: 'AI 助手 Pro', amountCents: 14500, cycle: 'monthly', nextRenewalDate: '2026-11-28', category: 'AI 工具', reminderDays: 3 },
  { name: '网盘超级会员', amountCents: 29800, cycle: 'yearly', nextRenewalDate: '2027-03-12', category: '云存储', reminderDays: 7 },
  { name: '外卖会员', amountCents: 1500, cycle: 'monthly', nextRenewalDate: '2026-11-22', category: '生活服务', reminderDays: null },
  { name: '英语听力', amountCents: 3000, cycle: 'monthly', nextRenewalDate: '2026-12-02', category: '学习', reminderDays: 3 },
  { name: '笔记应用', amountCents: 19800, cycle: 'yearly', nextRenewalDate: '2027-01-09', category: '效率工具', reminderDays: 7 },
  { name: '云服务器', amountCents: 6600, cycle: 'monthly', nextRenewalDate: '2026-12-08', category: '开发', reminderDays: 3 },
  { name: '域名', amountCents: 6900, cycle: 'yearly', nextRenewalDate: '2027-06-15', category: '开发', reminderDays: 14 },
  { name: '健身房月卡', amountCents: 9900, cycle: 'monthly', nextRenewalDate: '2026-12-01', category: '健康', reminderDays: 2 },
  { name: '读书会员', amountCents: 1800, cycle: 'monthly', nextRenewalDate: '2026-11-30', category: '阅读', reminderDays: null },
] as const;

/** Small deterministic PRNG so every local database gets the same "random" spending. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

type Tx = { type: 'expense' | 'income'; cents: number; category: string; title: string; minute: number; account: string };

function dayTransactions(date: string, rand: () => number): Tx[] {
  const out: Tx[] = [];
  const pick = <T,>(list: readonly T[]) => list[Math.floor(rand() * list.length)]!;
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8));
  const weekday = new Date(`${date}T12:00:00+08:00`).getUTCDay();
  const holiday = month === 7 || month === 8; // summer: fewer canteen meals, more trips
  if (rand() < 0.7) out.push({ type: 'expense', cents: 600 + Math.round(rand() * 900), category: '餐饮', title: pick(['早餐', '早餐与豆浆']), minute: 7 * 60 + 40, account: '校园卡' });
  out.push({ type: 'expense', cents: 1300 + Math.round(rand() * 1500), category: '餐饮', title: pick(['午餐', '食堂午餐', '麻辣烫']), minute: 12 * 60 + 5, account: holiday ? '微信支付' : '校园卡' });
  if (rand() < 0.85) out.push({ type: 'expense', cents: 1600 + Math.round(rand() * 2600), category: '餐饮', title: pick(['晚餐', '外卖', '快餐与饮品']), minute: 18 * 60 + 40, account: '微信支付' });
  if (rand() < 0.3) out.push({ type: 'expense', cents: 900 + Math.round(rand() * 1200), category: '餐饮', title: pick(['奶茶', '咖啡', '水果']), minute: 15 * 60 + 20, account: '支付宝' });
  if (rand() < (holiday ? 0.25 : 0.45)) out.push({ type: 'expense', cents: 200 + Math.round(rand() * 600), category: '交通', title: pick(['地铁', '公交', '共享单车']), minute: 8 * 60 + 15, account: '交通卡' });
  if ((weekday === 6 || weekday === 0) && rand() < 0.35) out.push({ type: 'expense', cents: 2500 + Math.round(rand() * 5500), category: '交通', title: '打车', minute: 21 * 60 + 10, account: '支付宝' });
  if (rand() < 0.12) out.push({ type: 'expense', cents: 1500 + Math.round(rand() * 4500), category: '日用', title: pick(['洗衣液与纸巾', '超市采购', '宿舍用品']), minute: 20 * 60, account: '支付宝' });
  if (rand() < 0.07) out.push({ type: 'expense', cents: 4000 + Math.round(rand() * 16000), category: '购物', title: pick(['衣服', '耳机配件', '运动鞋', '网购']), minute: 22 * 60 + 15, account: '支付宝' });
  if ((weekday === 5 || weekday === 6) && rand() < 0.25) out.push({ type: 'expense', cents: 3500 + Math.round(rand() * 6500), category: '娱乐', title: pick(['电影', '聚餐 AA', 'KTV', '桌游']), minute: 19 * 60 + 30, account: '微信支付' });
  if (rand() < 0.04) out.push({ type: 'expense', cents: 2000 + Math.round(rand() * 8000), category: '学习', title: pick(['打印资料', '参考书', '考试报名']), minute: 10 * 60 + 30, account: '微信支付' });
  if (rand() < 0.015) out.push({ type: 'expense', cents: 3000 + Math.round(rand() * 9000), category: '医疗', title: pick(['校医院', '药店']), minute: 16 * 60, account: '微信支付' });
  // Semester start (September) and summer trip (August) make the monthly bars move.
  if (date === '2026-09-02') out.push({ type: 'expense', cents: 48600, category: '学习', title: '本学期教材', minute: 11 * 60, account: '支付宝' });
  if (date === '2026-09-05') out.push({ type: 'expense', cents: 32900, category: '购物', title: '机械键盘', minute: 21 * 60, account: '支付宝' });
  if (date === '2026-08-12') out.push({ type: 'expense', cents: 56000, category: '交通', title: '暑假回家高铁往返', minute: 9 * 60, account: '支付宝' });
  if (date === '2026-08-14') out.push({ type: 'expense', cents: 38000, category: '娱乐', title: '和同学短途旅行', minute: 14 * 60, account: '微信支付' });
  if (date === '2026-06-18') out.push({ type: 'expense', cents: 59900, category: '购物', title: '平板电脑配件', minute: 20 * 60, account: '支付宝' });
  if (day === 1) out.push({ type: 'income', cents: 160000, category: '生活费', title: '本月生活费', minute: 9 * 60, account: '银行卡' });
  if (date === '2026-10-20') out.push({ type: 'income', cents: 300000, category: '奖学金', title: '学业奖学金', minute: 10 * 60, account: '银行卡' });
  if (month === 7 && day === 28) out.push({ type: 'income', cents: 180000, category: '工资', title: '暑期助教', minute: 18 * 60, account: '银行卡' });
  return out;
}

/** Adds the showcase once per owner. Returns whether anything was written. */
export function seedFinanceShowcase(ctx: AppContext, ownerId: string): { added: boolean; subscriptions: number; transactions: number } {
  if (ctx.db.get('SELECT 1 FROM subscriptions WHERE owner_id = ? AND note = ?', [ownerId, SHOWCASE_NOTE])) return { added: false, subscriptions: 0, transactions: 0 };
  const today = bjParts(ctx.clock.now()).date;
  const last = addDays(today, -1); // never write anything after the demo clock
  let transactions = 0;
  ctx.db.tx(() => {
    for (const s of SUBSCRIPTIONS) insertSubscription(ctx, ownerId, { ...s, note: SHOWCASE_NOTE });
    const rand = rng(20261119);
    for (let date = '2026-05-01'; date <= last; date = addDays(date, 1)) {
      for (const tx of dayTransactions(date, rand)) {
        const hh = String(Math.floor(tx.minute / 60)).padStart(2, '0');
        const mm = String(tx.minute % 60).padStart(2, '0');
        insertTransaction(ctx, ownerId, {
          type: tx.type, amount_cents: tx.cents, category: tx.category, title: tx.title, occurred_at: Date.parse(`${date}T${hh}:${mm}:00+08:00`),
          account: tx.account, note: SHOWCASE_NOTE, source: 'manual', external_ref: null,
        });
        transactions++;
      }
    }
  });
  return { added: true, subscriptions: SUBSCRIPTIONS.length, transactions };
}
