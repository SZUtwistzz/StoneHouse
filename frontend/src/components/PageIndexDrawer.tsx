import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Clock, RotateCcw, ShieldAlert, X } from 'lucide-react';
import { PAGE_CATALOG } from '../data/pageCatalog';
import { useAppStore } from '../store/AppStore';
import { toBeijingParts } from '../utils/dateTime';

export const PageIndexDrawer: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const navigate = useNavigate();
  const {
    resetDemoData,
    demoSimulateTimeout,
    setDemoSimulateTimeout,
    assignments,
    simulateDeadlineShift,
    connections,
    updateConnectionState,
  } = useAppStore();

  const dbLab3 = assignments.find((a) => a.id === 'asg-db-lab3');
  const isShiftedEarlier = toBeijingParts(dbLab3?.sourceDeadlineIso)?.hhmm === '13:50';
  const feishuConn = connections.find((c) => c.id === 'conn-feishu');
  const feishuReadOnly = feishuConn ? !feishuConn.canReplyAsSelf : false;

  const groups = Array.from(new Set(PAGE_CATALOG.map((p) => p.group)));

  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="演示模式控制与 49 页验收索引"
      onClick={onClose}
    >
      <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div className="demo-index-1">
          <div>
            <h2 className="demo-index-2">演示模式 · 验收控制台</h2>
            <p className="demo-index-3">
              当前仅本机保存（localStorage），未连接真实外部账号
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose} aria-label="关闭目录">
            <X size={15} />
          </button>
        </div>

        {/* Centralized Demo Controls (moved out of normal composer per P1-1 & P1-5) */}
        <div className="card-subtle demo-index-4">
          <div className="demo-index-5">
            演示环境异常模拟（集中控制）
          </div>

          <label className="demo-index-6">
            <span className="demo-index-7">
              <Clock size={14} color="var(--accent)" />
              <span>消息发送模拟超时（08）</span>
            </span>
            <input
              type="checkbox"
              checked={demoSimulateTimeout}
              onChange={(e) => setDemoSimulateTimeout(e.target.checked)}
            />
          </label>

          <label className="demo-index-6">
            <span className="demo-index-7">
              <ShieldAlert size={14} color="var(--accent)" />
              <span>飞书降级为仅读权限（不可回复）</span>
            </span>
            <input
              type="checkbox"
              checked={feishuReadOnly}
              onChange={(e) => {
                const nextReadOnly = e.target.checked;
                updateConnectionState('conn-feishu', {
                  canReplyAsSelf: !nextReadOnly,
                  replyScope: nextReadOnly ? '仅读（未授予本人回复）' : '以本人身份回复',
                });
              }}
            />
          </label>

          <div className="demo-index-8">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => simulateDeadlineShift('asg-db-lab3', !isShiftedEarlier)}
            >
              {isShiftedEarlier ? '恢复实验三截止 23:59' : '模拟实验三改期 13:50'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                resetDemoData();
                onClose();
              }}
            >
              <RotateCcw size={13} />
              <span>重置演示数据</span>
            </button>
            <button
              type="button"
              className="btn btn-sm btn-soft"
              onClick={() => {
                onClose();
                navigate('/onboarding');
              }}
            >
              初次使用 (48)
            </button>
          </div>
        </div>

        <div className="demo-index-9">
          全部 49 页验收目录（对照 pages.json）
        </div>

        <div className="demo-index-10">
          {groups.map((group) => (
            <div key={group}>
              <div className="demo-index-11">
                {group}
              </div>
              <div className="demo-index-12">
                {PAGE_CATALOG.filter((p) => p.group === group).map((page) => (
                  <button
                    key={page.id}
                    type="button"
                    className="nav-item demo-index-13"
                    onClick={() => {
                      onClose();
                      navigate(page.route);
                    }}
                  >
                    <span className="nav-item-left">
                      <span
                        className="tabular demo-index-14"
                      >
                        {page.id}
                      </span>
                      <span>{page.title}</span>
                    </span>
                    <span className="demo-index-15">{page.slug}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
