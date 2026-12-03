const CLOCK = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const WEEKDAY = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** HH:mm in Beijing time, or '' for a missing or unreadable time. */
export function clockLabel(iso: string | undefined) {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : CLOCK.format(date);
}

const dayNumber = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return y && m && d ? Date.UTC(y, m - 1, d) / 86_400_000 : NaN;
};

/**
 * A day divider's words: 今天 / 昨天 / 11 月 30 日 周一, with the year only when it differs from `today`.
 * Both dates are `YYYY-MM-DD` in Beijing time; `today` comes from the server clock.
 */
export function dayLabel(date: string, today: string) {
  const diff = dayNumber(today) - dayNumber(date);
  if (diff === 0) return '今天';
  if (diff === 1) return '昨天';
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return date;
  const weekday = WEEKDAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const year = today.slice(0, 4) === date.slice(0, 4) ? '' : `${y} 年 `;
  return `${year}${m} 月 ${d} 日 ${weekday}`;
}
