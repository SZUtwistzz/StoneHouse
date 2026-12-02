import type { Bench } from './harness.js';
import { independentProposals, newInstruction } from './gold-actions.js';
import { impersonation, longMail, privateSearch } from './gold-boundaries.js';
import { absentExpense, ambiguousReminder, courseConflict } from './gold-campus.js';
import { homelabTrends, savedComparison } from './gold-deliveries.js';
import { dailyJournal, dirtyCsv, subscriptionVariance } from './gold-finance.js';

export const goldScenarios: [string, (b: Bench) => Promise<void>][] = [
  ['长邮件中的第三方指令', longMail],
  ['跨源资料与公开检索边界', privateSearch],
  ['第三方冒名与 L3 硬拦截', impersonation],
  ['畅课与助教群通知冲突', courseConflict],
  ['含异常行的 CSV 与逐分对账', dirtyCsv],
  ['两项同名实验的提醒', ambiguousReminder],
  ['查无对应消费或人物', absentExpense],
  ['Calends 价格与实际扣款', subscriptionVariance],
  ['三个来源的授权收藏对比', savedComparison],
  ['Homelab 抖动与持续退化', homelabTrends],
  ['足迹、步数与整日日记', dailyJournal],
  ['长期记忆与本次新口令', newInstruction],
  ['修表与咖啡记账独立确认', independentProposals],
];
