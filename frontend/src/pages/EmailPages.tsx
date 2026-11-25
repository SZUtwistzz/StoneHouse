import React, { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowUpRight,
  CheckSquare,
  Mail,
  Paperclip,
  Wifi,
} from 'lucide-react';
import { useAppStore } from '../store/AppStore';
import { useLive } from '../live/api';
import { LiveMailList, LiveMailThread } from '../live/WorkbenchMail';
import type { EmailAccount } from '../types/models';

/* =========================================================
   09 多账号邮箱
========================================================= */
export const EmailListPage: React.FC = () => useLive() ? <LiveMailList /> : <PrototypeEmailListPage />;

const PrototypeEmailListPage: React.FC = () => {
  const navigate = useNavigate();
  const { emails, convertToTask, viewFilters, setViewFilter } = useAppStore();

  const activeAccount = (viewFilters['email'] as 'all' | 'unread' | EmailAccount) || 'all';
  const [selectedId, setSelectedId] = useState<string>(emails[0]?.id ?? '');

  const visibleEmails = useMemo(() => {
    return emails.filter((e) => {
      if (activeAccount === 'all') return true;
      if (activeAccount === 'unread') return e.unread;
      return e.account === activeAccount;
    });
  }, [emails, activeAccount]);

  const selected = visibleEmails.find((e) => e.id === selectedId) ?? visibleEmails[0];

  const handleConvertEmail = (emailId: string) => {
    const target = emails.find((e) => e.id === emailId);
    if (!target) return;
    const res = convertToTask({
      title: target.subject,
      dueLabel: '11 月 19 日 23:59',
      sourceRef: {
        type: 'email',
        id: target.id,
        account: target.account,
        label: `${target.account} · ${target.subject}`,
        route: `/email/${target.id}`,
      },
    });
    navigate(`/tasks/${res.task.id}/edit`);
  };

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <div className="page-title-row">
            <div className="page-icon-box">
              <Mail size={22} strokeWidth={1.7} />
            </div>
            <h1 className="page-title">多账号邮箱</h1>
          </div>
          <div className="filter-bar demo-mail-1">
            {(
              [
                ['all', '全部账号'],
                ['Gmail', 'Gmail'],
                ['QQ 邮箱', 'QQ 邮箱'],
                ['网易邮箱', '网易邮箱'],
                ['unread', '未读'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                className={`filter-chip ${activeAccount === k ? 'active-soft' : ''}`}
                onClick={() => setViewFilter('email', k)}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="page-header-actions">
          <button type="button" className="btn btn-sm" onClick={() => navigate('/connections')}>
            <Wifi size={14} />
            <span>连接管理</span>
          </button>
        </div>
      </div>

      <div className="two-col-divided">
        {/* Email List */}
        <div className="demo-mail-2">
          {visibleEmails.map((mail) => {
            const isSelected = selected?.id === mail.id;
            return (
              <div
                key={mail.id}
                role="button"
                tabIndex={0}
                onClick={() => {
                  setSelectedId(mail.id);
                  if (window.innerWidth < 900) {
                    navigate(`/email/${mail.id}`);
                  }
                }}
                style={{
                  padding: '13px 14px',
                  borderRadius: 12,
                  background: isSelected ? 'var(--bg-selected-warm)' : 'var(--bg-main)',
                  border: isSelected ? '1px solid #EEDBD0' : '1px solid var(--border)',
                  cursor: 'pointer',
                }}
              >
                <div className="demo-mail-3"
                >
                  <div className="demo-mail-4">
                    <span className="pill pill-accent demo-mail-5">
                      {mail.account}
                    </span>
                    <span className="demo-mail-6">{mail.subject}</span>
                  </div>
                  <span className="tabular demo-mail-7">
                    {mail.timeLabel}
                  </span>
                </div>
                <div className="demo-mail-8">
                  {mail.sender} · {mail.preview}
                </div>
              </div>
            );
          })}
        </div>

        {/* Desktop Email Preview */}
        {selected && (
          <div className="desktop-only demo-mail-9">
            <div className="demo-mail-10">
              <div>
                <span className="pill pill-accent">{selected.account}</span>
                <h2 className="demo-mail-11">{selected.subject}</h2>
                <div className="demo-mail-12">
                  {selected.sender}（{selected.senderEmail}）· {selected.timeLabel}
                </div>
              </div>
              <div className="demo-mail-13">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => handleConvertEmail(selected.id)}
                >
                  <CheckSquare size={14} />
                  <span>转待办</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => navigate(`/email/${selected.id}`)}
                >
                  打开线程
                </button>
              </div>
            </div>

            <div className="card-subtle demo-mail-14">
              {selected.body}
            </div>

            {selected.attachments.length > 0 && (
              <div className="demo-mail-15">
                {selected.attachments.map((att) => (
                  <span key={att.name} className="pill demo-mail-16">
                    <Paperclip size={13} />
                    <span>
                      {att.name} ({att.size})
                    </span>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

/* =========================================================
   10 邮件线程
========================================================= */
export const MailThreadPage: React.FC = () => useLive() ? <LiveMailThread /> : <PrototypeMailThreadPage />;

const PrototypeMailThreadPage: React.FC = () => {
  const { mailId } = useParams<{ mailId: string }>();
  const navigate = useNavigate();
  const { emails, convertToTask } = useAppStore();

  const mail = emails.find((m) => m.id === mailId);

  if (!mail) return <div className="card-subtle"><p>邮件不存在</p><button className="btn" onClick={() => navigate('/email')}>返回邮箱</button></div>;

  const handleConvert = () => {
    const res = convertToTask({
      title: mail.subject,
      dueLabel: '11 月 19 日 23:59',
      sourceRef: {
        type: 'email',
        id: mail.id,
        account: mail.account,
        label: `${mail.account} · ${mail.subject}`,
        route: `/email/${mail.id}`,
      },
    });
    navigate(`/tasks/${res.task.id}/edit`);
  };

  return (
    <div className="demo-mail-17">
      <div className="page-header">
        <div className="page-header-left">
          <button
            type="button"
            className="link-muted demo-mail-18"
            onClick={() => navigate('/email')}
          >
            <ArrowLeft size={15} />
            <span>返回邮箱</span>
          </button>
          <div className="demo-mail-19">
            <span className="pill pill-accent">{mail.account}</span>
            <h1 className="page-title demo-mail-20">
              {mail.subject}
            </h1>
          </div>
          <p className="page-subtitle">
            发件人：{mail.sender}（{mail.senderEmail}） · {mail.timeLabel}
          </p>
        </div>

        <div className="page-header-actions">
          <button type="button" className="btn btn-primary" onClick={handleConvert}>
            <CheckSquare size={15} />
            <span>转待办</span>
          </button>
          {mail.linkedAssignmentId && (
            <button
              type="button"
              className="btn"
              onClick={() => navigate(`/assignments/${mail.linkedAssignmentId}`)}
            >
              <span>查看来源</span>
              <ArrowUpRight size={15} />
            </button>
          )}
        </div>
      </div>

      <div className="card demo-mail-21">
        <div className="demo-mail-22">{mail.body}</div>
      </div>

      {mail.attachments.length > 0 && (
        <div className="card-subtle">
          <div className="demo-mail-23">附件</div>
          <div className="demo-mail-2">
            {mail.attachments.map((att) => (
              <div className="demo-mail-24"
                key={att.name}
              >
                <span className="demo-mail-25">
                  <Paperclip size={15} color="var(--accent)" />
                  <span>{att.name}</span>
                </span>
                <span className="tabular demo-mail-26">
                  {att.size}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
