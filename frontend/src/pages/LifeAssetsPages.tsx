import React, { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Activity,
  ArrowLeft,
  Bell,
  BookOpen,
  ChevronRight,
  CreditCard,
  Edit3,
  Footprints,
  MapPin,
  PieChart,
  Plus,
  Receipt,
} from 'lucide-react';
import { useAppStore } from '../store/AppStore';
import { DatePicker } from '../components/ui';
import { addDays } from '../utils/dateLabel';
import { DEMO_TODAY_DATE_KEY } from '../utils/schedule';
import { extractTimeHHmm, recoverLegacyTransactionDate } from '../utils/dateTime';
import type { TransactionItem } from '../types/models';

/* =========================================================
   26 日记
========================================================= */
export const JournalPage: React.FC = () => {
  const navigate = useNavigate();
  const { journals } = useAppStore();

  return (
    <div className="demo-life-1">
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <BookOpen size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">日记</h1>
          </div>
          <p className="page-subtitle">按日期整理的个人记录，草稿自动保存在本地</p>
        </div>

        <button
          type="button"
          className="btn btn-primary"
          onClick={() => navigate('/journal/jrn-1119/edit')}
        >
          <Plus size={15} />
          <span>写今天的日记</span>
        </button>
      </div>

      <div className="demo-life-2">
        {journals.map((entry) => (
          <div
            key={entry.id}
            role="button"
            tabIndex={0}
            onClick={() => navigate(`/journal/${entry.id}/edit`)}
            className={[entry.isDraft ? 'card-accent' : 'card', 'demo-life-3'].filter(Boolean).join(' ')}
          >
            <div className="demo-life-4">
              <div className="demo-life-5">
                <span className="tabular demo-life-6">
                  {entry.dateLabel} · {entry.weekdayLabel}
                </span>
                {entry.isDraft && <span className="pill pill-accent">草稿</span>}
              </div>
              <span className="tabular demo-life-7">
                更新于 {entry.updatedAt}
              </span>
            </div>
            <h2 className="demo-life-8">{entry.title}</h2>
            <p className="demo-life-9">
              {entry.content}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
};

/* =========================================================
   27 日记编辑
========================================================= */
export const JournalEditPage: React.FC = () => {
  const { entryId } = useParams<{ entryId?: string }>();
  const navigate = useNavigate();
  const { journals, saveJournalEntry, pushToast } = useAppStore();

  const existing = entryId ? journals.find((j) => j.id === entryId) : undefined;
  const [title, setTitle] = useState(existing?.title ?? '给实验留下一点记录');
  const [content, setContent] = useState(existing?.content ?? '');
  const [draftSavedHint, setDraftSavedHint] = useState('草稿已保存');

  const autoSave = (nextTitle: string, nextContent: string) => {
    saveJournalEntry({
      id: existing?.id ?? 'jrn-1119',
      dateLabel: existing?.dateLabel ?? '11 月 19 日',
      weekdayLabel: existing?.weekdayLabel ?? '星期四',
      title: nextTitle,
      content: nextContent,
      isDraft: true,
    });
    setDraftSavedHint('草稿已保存');
  };

  return (
    <div className="demo-life-10">
      <div className="page-header">
        <div className="page-header-left">
          <button
            type="button"
            className="link-muted demo-life-11"
            onClick={() => navigate('/journal')}
          >
            <ArrowLeft size={15} />
            <span>返回日记</span>
          </button>
          <p className="page-subtitle tabular demo-life-12">
            {existing?.dateLabel ?? '11 月 19 日'} · {existing?.weekdayLabel ?? '星期四'}
          </p>
        </div>

        <div className="page-header-actions">
          <span className="pill">{draftSavedHint}</span>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              saveJournalEntry({
                id: existing?.id ?? 'jrn-1119',
                dateLabel: existing?.dateLabel ?? '11 月 19 日',
                weekdayLabel: existing?.weekdayLabel ?? '星期四',
                title: title.trim() || '未命名日记',
                content,
                isDraft: false,
              });
              pushToast('日记已保存');
              navigate('/journal');
            }}
          >
            完成
          </button>
        </div>
      </div>

      <div className="card">
        <input
          className="input demo-life-13"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            autoSave(e.target.value, content);
          }}
          placeholder="日记标题"
        />
        <div className="demo-life-14" />
        <textarea
          className="textarea demo-life-15"
          value={content}
          onChange={(e) => {
            setContent(e.target.value);
            autoSave(title, e.target.value);
          }}
          placeholder="记录今天发生的事…"
        />
      </div>
    </div>
  );
};

/* =========================================================
   28 足迹
========================================================= */
export const FootprintsPage: React.FC = () => {
  const { footprints, addFootprint } = useAppStore();
  const [place, setPlace] = useState('');
  const [detail, setDetail] = useState('');

  return (
    <div className="demo-life-16">
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <Footprints size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">足迹</h1>
          </div>
          <p className="page-subtitle">按日期记录常去地点（不使用真实私人定位，支持手动记录）</p>
        </div>
      </div>

      <div className="two-col">
        <div className="demo-life-2">
          {/* Abstract Route Graphic */}
          <div className="card-subtle demo-life-17">
            <div className="demo-life-18">近期路线示意</div>
            <svg className="demo-life-19" viewBox="0 0 360 72">
              <path
                d="M 24 48 C 110 12, 180 62, 330 26"
                fill="none"
                stroke="#D97757"
                strokeWidth="2.5"
                strokeDasharray="6 5"
              />
              <circle cx="24" cy="48" r="6" fill="#D97757" />
              <circle cx="176" cy="42" r="5" fill="#FAF9F5" stroke="#D97757" strokeWidth="2.5" />
              <circle cx="330" cy="26" r="6" fill="#D97757" />
            </svg>
          </div>

          {footprints.map((fp) => (
            <div key={fp.id} className="card">
              <div className="demo-life-20">
                <span className="tabular demo-life-21">
                  {fp.dateLabel}
                </span>
                <span className="pill">{fp.source}</span>
              </div>
              <div className="demo-life-22">
                <MapPin size={15} color="var(--accent)" />
                <span>{fp.place}</span>
              </div>
              <div className="demo-life-23">{fp.detail}</div>
            </div>
          ))}
        </div>

        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            if (!place.trim()) return;
            addFootprint(place, detail);
            setPlace('');
            setDetail('');
          }}
        >
          <h2 className="demo-life-24">手动记录足迹</h2>
          <div className="field">
            <label className="field-label" htmlFor="fp-place">
              地点名称
            </label>
            <input
              id="fp-place"
              className="input"
              value={place}
              onChange={(e) => setPlace(e.target.value)}
              placeholder="例如：图书馆"
              required
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="fp-detail">
              补充说明
            </label>
            <input
              id="fp-detail"
              className="input"
              value={detail}
              onChange={(e) => setDetail(e.target.value)}
              placeholder="例如：三楼自习区"
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={!place.trim()}>
            添加记录
          </button>
        </form>
      </div>
    </div>
  );
};

/* =========================================================
   29 健康
========================================================= */
export const HealthPage: React.FC = () => {
  const navigate = useNavigate();
  const { health, addHealthRecord } = useAppStore();
  const todayRec = health.find((h) => h.id === 'h-thu') ?? health[0];

  const [stepsInput, setStepsInput] = useState(String(todayRec.steps));
  const [minutesInput, setMinutesInput] = useState(String(todayRec.activeMinutes));

  const maxSteps = Math.max(...health.map((h) => h.steps), 1000);

  return (
    <div className="demo-life-25">
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <Activity size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">健康</h1>
          </div>
          <p className="page-subtitle">本周示例活动记录，仅展示数值与来源，不做医疗或健康判断</p>
        </div>

        <button type="button" className="btn btn-sm" onClick={() => navigate('/connections')}>
          数据来源
        </button>
      </div>

      <div className="demo-life-26">
        <div className="card-accent">
          <div className="demo-life-21">今日步数</div>
          <div className="tabular demo-life-27">
            {todayRec.steps.toLocaleString()} 步
          </div>
          <div className="demo-life-28">{todayRec.source}</div>
        </div>
        <div className="card">
          <div className="demo-life-21">活动时长</div>
          <div className="tabular demo-life-27">
            {todayRec.activeMinutes} 分钟
          </div>
          <div className="demo-life-28">本周每日记录</div>
        </div>
      </div>

      <div className="two-col">
        <div className="card">
          <h2 className="demo-life-29">本周步数</h2>
          <div className="demo-life-30">
            {health.map((rec) => {
              const pct = Math.max(12, Math.round((rec.steps / maxSteps) * 100));
              const isToday = rec.id === 'h-thu';
              return (
                <div className="demo-life-31" key={rec.id}>
                  <div
                    style={{
                      width: '100%',
                      maxWidth: 32,
                      height: `${pct}%`,
                      borderRadius: '8px 8px 4px 4px',
                      background: isToday ? 'var(--accent)' : 'var(--accent-soft)',
                    }}
                    title={`${rec.dayLabel}: ${rec.steps} 步`}
                  />
                  <span style={{ fontSize: 12, color: isToday ? 'var(--accent-text)' : 'var(--text-secondary)', fontWeight: isToday ? 650 : 400 }}>
                    {rec.dayLabel}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            addHealthRecord(Number(stepsInput) || 0, Number(minutesInput) || 0);
          }}
        >
          <h2 className="demo-life-24">手动记录今日数据</h2>
          <div className="field">
            <label className="field-label" htmlFor="health-steps">
              步数
            </label>
            <input
              id="health-steps"
              type="number"
              className="input tabular"
              value={stepsInput}
              onChange={(e) => setStepsInput(e.target.value)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="health-min">
              活动时长（分钟）
            </label>
            <input
              id="health-min"
              type="number"
              className="input tabular"
              value={minutesInput}
              onChange={(e) => setMinutesInput(e.target.value)}
            />
          </div>
          <button type="submit" className="btn btn-primary">
            保存手动记录
          </button>
        </form>
      </div>
    </div>
  );
};

function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-');
  return `${y} 年 ${Number(m)} 月`;
}

function formatDateGroup(dateIso: string): string {
  const [, m, d] = dateIso.split('-');
  return `${Number(m)} 月 ${Number(d)} 日`;
}

/* =========================================================
   30 账单明细 (P1-4: 严格按所选月份隔离统计)
========================================================= */
export const LedgerPage: React.FC = () => {
  const navigate = useNavigate();
  const { transactions, selectedLedgerMonth, setSelectedLedgerMonth } = useAppStore();
  const [catFilter, setCatFilter] = useState<string>('全部');

  const availableMonths = useMemo(() => {
    const set = new Set<string>(['2026-11', '2026-10', selectedLedgerMonth]);
    transactions.forEach((t) => {
      if (t.monthKey) set.add(t.monthKey);
    });
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [transactions, selectedLedgerMonth]);

  const monthTransactions = useMemo(
    () =>
      transactions
        .filter((t) => t.monthKey === selectedLedgerMonth)
        .sort((a, b) => b.dateIso.localeCompare(a.dateIso)),
    [transactions, selectedLedgerMonth]
  );

  const visible = useMemo(
    () =>
      catFilter === '全部'
        ? monthTransactions
        : monthTransactions.filter((t) => t.category === catFilter),
    [monthTransactions, catFilter]
  );

  const grouped = useMemo(() => {
    const map = new Map<string, TransactionItem[]>();
    visible.forEach((tx) => {
      const list = map.get(tx.dateGroup) ?? [];
      list.push(tx);
      map.set(tx.dateGroup, list);
    });
    return Array.from(map.entries());
  }, [visible]);

  const monthExpenseTotal = monthTransactions
    .filter((t) => t.type === 'expense')
    .reduce((acc, t) => acc + t.amount, 0);
  const monthIncomeTotal = monthTransactions
    .filter((t) => t.type === 'income')
    .reduce((acc, t) => acc + t.amount, 0);

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <Receipt size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">账本</h1>
          </div>
          <div className="filter-bar demo-life-32">
            <button type="button" className="filter-chip active-soft">
              账单明细
            </button>
            <button type="button" className="filter-chip" onClick={() => navigate('/finance')}>
              财务概览
            </button>
            <select
              aria-label="选择账单月份"
              className="select demo-life-33"
              value={selectedLedgerMonth}
              onChange={(e) => setSelectedLedgerMonth(e.target.value)}
            >
              {availableMonths.map((mk) => (
                <option key={mk} value={mk}>
                  {formatMonthLabel(mk)}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="page-header-actions">
          <button type="button" className="btn btn-primary" onClick={() => navigate('/ledger/new')}>
            <Plus size={15} />
            <span>记一笔</span>
          </button>
        </div>
      </div>

      <div className="two-col">
        <div>
          <div className="filter-bar demo-life-34">
            {['全部', '餐饮', '交通', '订阅', '购物', '日用'].map((c) => (
              <button
                key={c}
                type="button"
                className={`btn btn-sm ${catFilter === c ? 'btn-soft' : 'btn-ghost'}`}
                onClick={() => setCatFilter(c)}
              >
                {c}
              </button>
            ))}
          </div>

          {grouped.length === 0 ? (
            <div className="card-subtle demo-life-35">
              {formatMonthLabel(selectedLedgerMonth)} 暂无账单记录
            </div>
          ) : (
            <div className="demo-life-36">
              {grouped.map(([dateLabel, list]) => {
                const daySum = list.reduce(
                  (s, t) => s + (t.type === 'expense' ? -t.amount : t.amount),
                  0
                );
                return (
                  <div key={dateLabel} className="card demo-life-37">
                    <div className="demo-life-38"
                    >
                      <strong className="demo-life-39">{dateLabel}</strong>
                      <span className="tabular">
                        合计 {daySum < 0 ? `−${Math.abs(daySum).toFixed(2)}` : `+${daySum.toFixed(2)}`}
                      </span>
                    </div>
                    {list.map((tx, idx) => (
                      <button
                        key={tx.id}
                        type="button"
                        onClick={() => navigate(`/ledger/${tx.id}`)}
                        style={{
                          width: '100%',
                          textAlign: 'left',
                          background: 'transparent',
                          border: 'none',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '13px 16px',
                          borderBottom: idx === list.length - 1 ? 'none' : '1px solid var(--border)',
                          cursor: 'pointer',
                        }}
                      >
                        <div>
                          <div className="demo-life-40">
                            {tx.category} · {tx.title}
                          </div>
                          <div className="tabular demo-life-41">
                            {tx.timeLabel} · {tx.source}
                          </div>
                        </div>
                        <div className="demo-life-5">
                          <span
                            className="tabular"
                            style={{
                              fontWeight: 650,
                              fontSize: 15.5,
                              color: tx.type === 'expense' ? 'var(--accent-text)' : 'var(--status-ok)',
                            }}
                          >
                            {tx.type === 'expense' ? '−' : '+'}
                            {tx.amount.toFixed(2)}
                          </span>
                          <ChevronRight size={15} color="var(--text-muted)" />
                        </div>
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="card">
          <div className="demo-life-21">
            {formatMonthLabel(selectedLedgerMonth)} 支出汇总
          </div>
          <div className="tabular demo-life-42">
            ¥{monthExpenseTotal.toFixed(2)}
          </div>
          {monthIncomeTotal > 0 && (
            <div className="tabular demo-life-43">
              本月收入：+¥{monthIncomeTotal.toFixed(2)}
            </div>
          )}
          <p className="demo-life-44">
            账本明细与财务概览按所选月份严格隔离汇总；修改订阅提醒不会自动生成账单或扣款。
          </p>
          <button type="button" className="btn btn-soft" onClick={() => navigate('/finance')}>
            <PieChart size={15} />
            <span>打开财务概览</span>
          </button>
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   31 财务概览 (P1-4: 按选中月份隔离计算，2026-11 = ¥142.00)
========================================================= */
export const FinancePage: React.FC = () => {
  const navigate = useNavigate();
  const { transactions, selectedLedgerMonth, setSelectedLedgerMonth } = useAppStore();

  const availableMonths = useMemo(() => {
    const set = new Set<string>(['2026-11', '2026-10', selectedLedgerMonth]);
    transactions.forEach((t) => {
      if (t.monthKey) set.add(t.monthKey);
    });
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [transactions, selectedLedgerMonth]);

  const monthRecords = transactions.filter((t) => t.monthKey === selectedLedgerMonth);
  const expenses = monthRecords.filter((t) => t.type === 'expense');
  const incomes = monthRecords.filter((t) => t.type === 'income');
  const total = expenses.reduce((sum, t) => sum + t.amount, 0);
  const incomeTotal = incomes.reduce((sum, t) => sum + t.amount, 0);

  const byCategory = useMemo(() => {
    const map = new Map<string, number>();
    expenses.forEach((t) => {
      map.set(t.category, (map.get(t.category) ?? 0) + t.amount);
    });
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [expenses]);

  const colors = ['#D97757', '#E7C8B5', '#CFC7DE', '#B9C8B6', '#C8BCA2'];

  return (
    <div className="demo-life-45">
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <PieChart size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">财务概览</h1>
          </div>
          <div className="filter-bar demo-life-32">
            <button type="button" className="filter-chip" onClick={() => navigate('/ledger')}>
              账单明细
            </button>
            <button type="button" className="filter-chip active-soft">
              财务概览
            </button>
            <select
              aria-label="选择概览月份"
              className="select demo-life-33"
              value={selectedLedgerMonth}
              onChange={(e) => setSelectedLedgerMonth(e.target.value)}
            >
              {availableMonths.map((mk) => (
                <option key={mk} value={mk}>
                  {formatMonthLabel(mk)}
                </option>
              ))}
            </select>
          </div>
        </div>

        <button type="button" className="btn btn-primary" onClick={() => navigate('/ledger/new')}>
          <Plus size={15} />
          <span>记一笔</span>
        </button>
      </div>

      <div className="card demo-life-46">
        <div className="demo-life-47">
          <span className="demo-life-48">
            {formatMonthLabel(selectedLedgerMonth)} · 本月支出
          </span>
          <button type="button" className="link-muted" onClick={() => navigate('/ledger')}>
            <span>查看明细</span>
            <ChevronRight size={15} />
          </button>
        </div>
        <div className="tabular demo-life-49">
          ¥{total.toFixed(2)}
        </div>
        {incomeTotal > 0 && (
          <div className="tabular demo-life-50">
            本月收入：+¥{incomeTotal.toFixed(2)}（与支出分开统计）
          </div>
        )}

        {/* Segmented Progress Bar */}
        {total > 0 && (
          <div className="demo-life-51">
            {byCategory.map(([cat, amount], idx) => (
              <div
                key={cat}
                style={{
                  width: `${(amount / total) * 100}%`,
                  background: colors[idx % colors.length],
                }}
                title={`${cat} ¥${amount.toFixed(2)}`}
              />
            ))}
          </div>
        )}

        <div className="demo-life-52">
          {byCategory.map(([cat, amount], idx) => (
            <span key={cat} className="tabular demo-life-53">
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 3,
                  background: colors[idx % colors.length],
                }}
              />
              <span>
                {cat} ¥{amount.toFixed(2)}
              </span>
            </span>
          ))}
        </div>
      </div>

      <div className="card">
        <div className="section-heading">
          <h2>支出分类</h2>
          <button type="button" className="link-muted" onClick={() => navigate('/subscriptions')}>
            <span>查看订阅</span>
            <ChevronRight size={14} />
          </button>
        </div>
        {byCategory.length === 0 ? (
          <div className="demo-life-48">该月份暂无支出分类记录</div>
        ) : (
          byCategory.map(([cat, amount], idx) => (
            <div
              key={cat}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                padding: '12px 0',
                borderBottom: idx === byCategory.length - 1 ? 'none' : '1px solid var(--border)',
                fontSize: 15,
              }}
            >
              <strong>{cat}</strong>
              <div className="tabular demo-life-54">
                <span>¥{amount.toFixed(2)}</span>
                <span className="demo-life-55">
                  {total > 0 ? ((amount / total) * 100).toFixed(1) : '0.0'}%
                </span>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};

/* =========================================================
   32 单笔账单详情
========================================================= */
export const TransactionDetailPage: React.FC = () => {
  const { txId } = useParams<{ txId: string }>();
  const navigate = useNavigate();
  const { transactions } = useAppStore();

  const tx = transactions.find((t) => t.id === txId) ?? transactions[0];
  if (!tx) return null;

  return (
    <div className="demo-life-56">
      <div className="page-header">
        <button
          type="button"
          className="link-muted demo-life-57"
          onClick={() => navigate('/ledger')}
        >
          <ArrowLeft size={15} />
          <span>返回账单明细</span>
        </button>

        <button type="button" className="btn" onClick={() => navigate(`/ledger/${tx.id}/edit`)}>
          <Edit3 size={15} />
          <span>编辑</span>
        </button>
      </div>

      <div className="card">
        <div className="demo-life-58">
          <div className="demo-life-59">{tx.title}</div>
          <div
            className="tabular"
            style={{
              fontSize: 36,
              fontWeight: 750,
              color: tx.type === 'expense' ? 'var(--accent-text)' : 'var(--status-ok)',
            }}
          >
            {tx.type === 'expense' ? '−¥' : '+¥'}
            {tx.amount.toFixed(2)}
          </div>
          <span className="pill demo-life-32">
            {tx.type === 'expense' ? '支出' : '收入'}
          </span>
        </div>

        <div className="demo-life-60">
          <span className="demo-life-61">分类</span>
          <strong>{tx.category}</strong>
          <span className="demo-life-61">时间</span>
          <span className="tabular">{tx.timeLabel}</span>
          <span className="demo-life-61">账户</span>
          <span>{tx.account}</span>
          <span className="demo-life-61">备注</span>
          <span>{tx.note || '—'}</span>
          <span className="demo-life-61">来源</span>
          <span>来源：{tx.source}</span>
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   33 记账与编辑
========================================================= */
export const TransactionEditPage: React.FC = () => {
  const { txId } = useParams<{ txId?: string }>();
  const navigate = useNavigate();
  const { transactions, saveTransaction } = useAppStore();

  const existing = txId ? transactions.find((t) => t.id === txId) : undefined;
  const recoveredExisting = existing
    ? recoverLegacyTransactionDate(existing.dateGroup, existing.timeLabel)
    : null;
  const initialDateIso = existing
    ? existing.dateIso || recoveredExisting?.dateIso || ''
    : '2026-11-19';
  const originalTimeHHmm = existing
    ? extractTimeHHmm(existing.timeLabel) ?? recoveredExisting?.timeHHmm ?? null
    : '13:40';

  const [type, setType] = useState<'expense' | 'income'>(existing?.type ?? 'expense');
  const [amount, setAmount] = useState(existing ? existing.amount.toFixed(2) : '');
  const [category, setCategory] = useState<TransactionItem['category']>(existing?.category ?? '餐饮');
  const [dateIso, setDateIso] = useState(initialDateIso);
  const [title, setTitle] = useState(existing?.title ?? '');
  const [note, setNote] = useState(existing?.note ?? '');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const num = parseFloat(amount);
    if (Number.isNaN(num) || num <= 0) return;

    const hasValidDate = /^\d{4}-\d{2}-\d{2}$/.test(dateIso);
    const dateChanged = Boolean(existing && dateIso !== initialDateIso);

    // P0-E: If editing an existing record and user didn't change the date, preserve original dateGroup, timeLabel, dateIso, and monthKey verbatim!
    let nextDateIso = hasValidDate ? dateIso : existing?.dateIso ?? '';
    let nextMonthKey = hasValidDate ? dateIso.slice(0, 7) : existing?.monthKey ?? '2026-11';
    let nextDateGroup = existing ? existing.dateGroup : hasValidDate ? formatDateGroup(dateIso) : '';
    let nextTimeLabel = existing?.timeLabel ?? `${nextDateGroup} 13:40`;

    if (!existing) {
      nextDateIso = hasValidDate ? dateIso : '2026-11-19';
      nextMonthKey = nextDateIso.slice(0, 7);
      nextDateGroup = formatDateGroup(nextDateIso);
      nextTimeLabel = `${nextDateGroup} 13:40`;
    } else if (dateChanged && hasValidDate) {
      nextDateGroup = formatDateGroup(dateIso);
      nextTimeLabel = originalTimeHHmm ? `${nextDateGroup} ${originalTimeHHmm}` : nextDateGroup;
    }

    const saved = saveTransaction({
      id: existing?.id,
      type,
      amount: num,
      category,
      title: title.trim() || category,
      monthKey: nextMonthKey,
      dateIso: nextDateIso,
      dateGroup: nextDateGroup,
      timeLabel: nextTimeLabel,
      account: existing?.account ?? '个人记录',
      note: note.trim(),
      source: existing?.source ?? '手动记录',
    });
    navigate(`/ledger/${saved.id}`);
  };

  return (
    <div className="demo-life-56">
      <div className="page-header">
        <div className="page-header-left">
          <button
            type="button"
            className="link-muted demo-life-11"
            onClick={() => navigate('/ledger')}
          >
            <ArrowLeft size={15} />
            <span>返回账本</span>
          </button>
          <h1 className="page-title demo-life-62">
            {existing ? '编辑账单' : '记一笔'}
          </h1>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="card">
        <div className="demo-life-63">
          <button
            type="button"
            className={`btn ${type === 'expense' ? 'btn-primary' : ''}`}
            onClick={() => setType('expense')}
          >
            支出
          </button>
          <button
            type="button"
            className={`btn ${type === 'income' ? 'btn-primary' : ''}`}
            onClick={() => setType('income')}
          >
            收入
          </button>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="tx-amount">
            金额（元）
          </label>
          <input
            id="tx-amount"
            type="number"
            step="0.01"
            className="input tabular"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="18.00"
            required
          />
        </div>

        <div className="field">
          <span className="field-label">分类</span>
          <div className="demo-life-64">
            {(['餐饮', '交通', '订阅', '购物', '日用', '其他'] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                className={`btn btn-sm ${category === cat ? 'btn-primary' : ''}`}
                onClick={() => setCategory(cat)}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="tx-date">
            记账日期
          </label>
          <DatePicker id="tx-date" value={dateIso} today={DEMO_TODAY_DATE_KEY} onChange={setDateIso}
            presets={[{ label: '今天', value: ({ today }) => today }, { label: '昨天', value: ({ today }) => addDays(today, -1) }]} />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="tx-title">
            项目名称
          </label>
          <input
            id="tx-title"
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如：午餐"
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="tx-note">
            备注
          </label>
          <input
            id="tx-note"
            className="input"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="选填"
          />
        </div>

        <div className="demo-life-65">
          <button type="button" className="btn" onClick={() => navigate('/ledger')}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={!amount}>
            保存
          </button>
        </div>
      </form>
    </div>
  );
};

/* =========================================================
   34 订阅
========================================================= */
export const SubscriptionsPage: React.FC = () => {
  const navigate = useNavigate();
  const { subscriptions, saveSubscription } = useAppStore();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [date, setDate] = useState('12 月 15 日');

  const totalMonthly = subscriptions.reduce((s, item) => s + item.monthlyPrice, 0);

  return (
    <div className="demo-life-66">
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <CreditCard size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">订阅</h1>
          </div>
          <p className="page-subtitle">手工记录。修改订阅或续费提醒不会产生真实扣款，也不自动改写账本。</p>
        </div>

        <button type="button" className="btn btn-primary" onClick={() => setAdding((v) => !v)}>
          <Plus size={15} />
          <span>添加订阅</span>
        </button>
      </div>

      {adding && (
        <form
          className="card-accent demo-life-67"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim() || !price) return;
            saveSubscription({
              name: name.trim(),
              monthlyPrice: parseFloat(price) || 0,
              cycle: '每月',
              nextRenewalDate: date,
              reminderRule: '提前 3 天提醒',
              category: '订阅',
              source: '手工记录',
            });
            setName('');
            setPrice('');
            setAdding(false);
          }}
        >
          <div>
            <label className="field-label demo-life-68">服务名称</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：播客会员" required />
          </div>
          <div>
            <label className="field-label demo-life-68">月度金额（元）</label>
            <input className="input tabular" type="number" step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="15.00" required />
          </div>
          <div>
            <label className="field-label demo-life-68">下次续费</label>
            <input className="input" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <button type="submit" className="btn btn-primary">保存订阅</button>
        </form>
      )}

      <div className="two-col">
        <div className="card">
          <h2 className="demo-life-69">即将续费</h2>
          <div className="demo-life-70">
            {subscriptions.map((sub, idx) => (
              <div
                key={sub.id}
                role="button"
                tabIndex={0}
                onClick={() => navigate(`/subscriptions/${sub.id}`)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '13px 14px',
                  borderRadius: 12,
                  background: idx === 0 ? 'var(--bg-selected-warm)' : 'var(--bg-main)',
                  border: '1px solid var(--border)',
                  cursor: 'pointer',
                }}
              >
                <div>
                  <div className="demo-life-71">{sub.name}</div>
                  <div className="demo-life-72">
                    {sub.reminderRule} · {sub.source}
                  </div>
                </div>
                <div className="demo-life-73">
                  <div className="tabular demo-life-74">
                    ¥{sub.monthlyPrice.toFixed(2)} / 月
                  </div>
                  <div className="tabular demo-life-75">
                    {sub.nextRenewalDate}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="demo-life-76">每月订阅支出</div>
          <div className="tabular demo-life-77">
            ¥{totalMonthly.toFixed(2)} / 月
          </div>
          <button type="button" className="btn btn-soft btn-sm" onClick={() => navigate('/finance')}>
            对照财务概览
          </button>
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   35 订阅详情与续费提醒
========================================================= */
export const RenewalPage: React.FC = () => {
  const { subId } = useParams<{ subId: string }>();
  const navigate = useNavigate();
  const { subscriptions, updateSubscriptionReminder } = useAppStore();

  const sub = subscriptions.find((s) => s.id === subId) ?? subscriptions[0];
  const [cycle, setCycle] = useState<'每月' | '每年'>(sub.cycle);
  const [nextDate, setNextDate] = useState(sub.nextRenewalDate);
  const [reminderRule, setReminderRule] = useState(sub.reminderRule);

  return (
    <div className="demo-life-56">
      <div className="page-header">
        <div className="page-header-left">
          <button
            type="button"
            className="link-muted demo-life-11"
            onClick={() => navigate('/subscriptions')}
          >
            <ArrowLeft size={15} />
            <span>返回订阅</span>
          </button>
          <h1 className="page-title demo-life-12">
            {sub.name}
          </h1>
          <p className="page-subtitle tabular">
            ¥{sub.monthlyPrice.toFixed(2)} / 月 · 下次续费 {sub.nextRenewalDate}
          </p>
        </div>
      </div>

      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          updateSubscriptionReminder(sub.id, cycle, reminderRule, nextDate);
          navigate('/subscriptions');
        }}
      >
        <div className="field">
          <label className="field-label" htmlFor="sub-cycle">
            付费周期
          </label>
          <select
            id="sub-cycle"
            className="select"
            value={cycle}
            onChange={(e) => setCycle(e.target.value as '每月' | '每年')}
          >
            <option value="每月">每月</option>
            <option value="每年">每年</option>
          </select>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="sub-date">
            下次续费日期
          </label>
          <input
            id="sub-date"
            className="input"
            value={nextDate}
            onChange={(e) => setNextDate(e.target.value)}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="sub-reminder">
            续费提醒
          </label>
          <select
            id="sub-reminder"
            className="select"
            value={reminderRule}
            onChange={(e) => setReminderRule(e.target.value)}
          >
            <option value="提前 1 天提醒">提前 1 天提醒</option>
            <option value="提前 3 天提醒">提前 3 天提醒</option>
            <option value="提前 7 天提醒">提前 7 天提醒</option>
            <option value="不提醒">不提醒</option>
          </select>
        </div>

        <div className="card-subtle demo-life-78">
          <Bell size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
          保存提醒仅更新你的个人提醒记录，不会对接支付渠道或产生真实扣款。
        </div>

        <div className="demo-life-65">
          <button type="button" className="btn" onClick={() => navigate('/subscriptions')}>
            取消
          </button>
          <button type="submit" className="btn btn-primary">
            保存提醒
          </button>
        </div>
      </form>
    </div>
  );
};
