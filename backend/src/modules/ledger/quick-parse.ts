/**
 * 记一笔 one-liner: 「午饭 麦当劳 32 微信」「昨天晚上 打车 26.5 支付宝」「收到 生活费 1500」.
 * Pure function: amount, income/expense, time, account and the leftover title. Categories come from classify().
 */
import { addDays, bjDateAt, bjParts } from '../../platform/time.js';

export interface QuickEntry {
  type: 'expense' | 'income';
  amountCents: number | null;
  title: string;
  account: string;
  occurredAt: number;
  missing: Array<'amount' | 'title'>;
}

const WEEKDAY: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
const INCOME_RE = /收到|收入|工资|薪水|薪资|奖学金|助学金|生活费|退款|报销|转入|红包收入/;
const DROP_WORDS = /记一笔|记账|花了|花费|消费了?|支出|付了|买了|收到|收入了?|一共|总共|用|刷/g;

/** Account words people type → hints that match the owner's real account names. */
const ACCOUNT_ALIASES: Array<[RegExp, string, string[]]> = [
  [/微信支付|微信|零钱/, '微信', ['微信', '零钱']],
  [/支付宝|余额宝|花呗/, '支付宝', ['支付宝', '余额宝', '花呗']],
  [/信用卡/, '信用卡', ['信用卡']],
  [/银行卡|储蓄卡|借记卡/, '银行卡', ['储蓄卡', '银行']],
  [/校园卡|饭卡/, '校园卡', ['校园卡', '饭卡']],
  [/现金/, '现金', ['现金']],
];

function takeAmount(text: string): [number | null, string] {
  const candidates: Array<{ cents: number; index: number; len: number; strong: boolean }> = [];
  const re = /([¥￥])?\s*(\d+(?:\.\d{1,2})?)\s*(元|块(?:钱)?|rmb)?(?:\s*(\d)(?:毛|角)?(?!\d))?/gi;
  for (const m of text.matchAll(re)) {
    const yuan = Number(m[2]);
    if (!Number.isFinite(yuan) || yuan <= 0) continue;
    let cents = Math.round(yuan * 100);
    // 「9块9」「3块5毛」
    if (m[3] && /块/.test(m[3]) && m[4] && !m[2]!.includes('.')) cents += Number(m[4]) * 10;
    else if (m[4]) continue; // a lone trailing digit without 块 is not part of an amount
    candidates.push({ cents, index: m.index!, len: m[0].length, strong: !!(m[1] || m[3]) });
  }
  const pick = candidates.find((c) => c.strong) ?? candidates.at(-1);
  if (!pick || pick.cents > 100_000_000) return [null, text];
  return [pick.cents, text.slice(0, pick.index) + ' ' + text.slice(pick.index + pick.len)];
}

function takeTime(text: string, now: number): [number, string] {
  const today = bjParts(now);
  let date = today.date;
  let explicitDate = false;
  let minute: number | null = null;
  let rest = text;
  const cut = (re: RegExp, fn: (m: RegExpExecArray) => void) => {
    const m = re.exec(rest);
    if (!m) return;
    fn(m);
    rest = rest.slice(0, m.index) + ' ' + rest.slice(m.index + m[0].length);
  };

  cut(/大前天|前天|昨天|今天/, (m) => {
    date = addDays(today.date, { 今天: 0, 昨天: -1, 前天: -2, 大前天: -3 }[m[0]]!);
    explicitDate = m[0] !== '今天';
  });
  cut(/(上)?(?:周|星期|礼拜)([一二三四五六日天])/, (m) => {
    const target = WEEKDAY[m[2]!]!;
    // 「周三」= the latest Wednesday up to today; 「上周三」= Wednesday of last calendar week (weeks start Monday).
    const back = m[1] ? today.weekday + 7 - target : (today.weekday - target + 7) % 7;
    date = addDays(today.date, -back);
    explicitDate = back !== 0;
  });
  cut(/(\d{1,2})\s*(?:月|\/)\s*(\d{1,2})\s*(?:日|号)?/, (m) => {
    const month = Number(m[1]);
    const day = Number(m[2]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return;
    let year = today.year;
    const candidate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (candidate > today.date) year--;
    date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    explicitDate = date !== today.date;
  });
  cut(/([01]?\d|2[0-3])\s*[:：]\s*([0-5]\d)/, (m) => { minute = Number(m[1]) * 60 + Number(m[2]); });
  if (minute === null) cut(/([01]?\d|2[0-3])\s*点\s*(半|(\d{1,2})\s*分?)?/, (m) => {
    minute = Number(m[1]) * 60 + (m[2] === '半' ? 30 : m[3] ? Math.min(59, Number(m[3])) : 0);
  });

  let partOfDay: number | null = null;
  cut(/凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里|半夜/, (m) => {
    partOfDay = { 凌晨: 120, 半夜: 0, 早上: 480, 早晨: 480, 上午: 600, 中午: 720, 下午: 900, 傍晚: 1080, 晚上: 1140, 夜里: 1320 }[m[0]]!;
  });
  if (minute !== null && partOfDay !== null && partOfDay >= 720 && (minute as number) < 720) minute = (minute as number) + 720; // 晚上 7 点
  // Meal words stay in the title but suggest a time for past days.
  const meal = /早饭|早餐/.test(rest) ? 480 : /午饭|午餐/.test(rest) ? 720 : /晚饭|晚餐/.test(rest) ? 1140 : /夜宵|宵夜/.test(rest) ? 1320 : null;

  const fallback = explicitDate ? 720 : today.minuteOfDay;
  let chosen: number = minute ?? partOfDay ?? (explicitDate ? meal : null) ?? fallback;
  if (!explicitDate && date === today.date && minute === null && chosen > today.minuteOfDay) chosen = today.minuteOfDay; // vague words never land in the future
  return [bjDateAt(date, chosen), rest];
}

function takeAccount(text: string, accounts: readonly string[]): [string, string] {
  const exact = [...accounts].sort((a, b) => b.length - a.length).find((a) => a.length >= 2 && text.includes(a));
  if (exact) return [exact, text.replace(exact, ' ')];
  for (const [re, label, hints] of ACCOUNT_ALIASES) {
    const m = re.exec(text);
    if (!m) continue;
    const owned = accounts.find((a) => hints.some((h) => a.includes(h)));
    return [owned ?? label, text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length)];
  }
  return ['', text];
}

export function parseQuickEntry(input: string, opts: { now: number; accounts?: readonly string[]; type?: 'expense' | 'income' }): QuickEntry {
  let text = input.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const type = opts.type ?? (INCOME_RE.test(text) ? 'income' : 'expense');
  let occurredAt: number;
  [occurredAt, text] = takeTime(text, opts.now);
  let account: string;
  [account, text] = takeAccount(text, opts.accounts ?? []);
  let amountCents: number | null;
  [amountCents, text] = takeAmount(text);
  const title = text
    .replace(DROP_WORDS, ' ')
    .replace(/[，,。.;；、+＋]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  const missing: QuickEntry['missing'] = [];
  if (amountCents === null) missing.push('amount');
  if (!title) missing.push('title');
  return { type, amountCents, title, account, occurredAt, missing };
}
