import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Disclosure, InlineAlert, ListGroup, ListRow, Switch, TimePicker } from '../components/ui';
import { SettingGroup, SettingRow } from './SettingsRow';
import { beijingDateTimeLabel } from '../utils/dateTime';
import { ApiError, type Get, useResource, write } from './api';
import { LoadNotice, useWorkbenchAction } from './WorkbenchShared';

type Schedule = Get<'/v1/assistant/day-settings'>;
const kinds = { playbook: '工作习惯', knowledge_link: '资料关联', lesson: '修订经验' };

function ScheduleRows({ saved, reload }: { saved: Schedule; reload: () => void }) {
  const [draft, setDraft] = useState(saved);
  const save = useWorkbenchAction();
  // Each change saves at once; the reload brings the new version back as `saved`.
  const apply = <K extends keyof Schedule>(key: K, value: Schedule[K]) => {
    const next = { ...draft, [key]: value };
    setDraft(next);
    if (next.quietEnabled && next.quietStart === next.quietEnd) return;
    const { version, ...patch } = next;
    void save.run(
      JSON.stringify(next),
      (idem) => write('PATCH', '/v1/assistant/day-settings', patch, { key: idem, version }),
      reload,
      (error) => {
        if (error instanceof ApiError && error.status === 412) reload();
      },
    );
  };
  const clock = (label: string, key: 'dreamAt' | 'quietStart' | 'quietEnd', disabled: boolean) => (
    <TimePicker value={draft[key]} onChange={(value) => apply(key, value)} ariaLabel={label} disabled={disabled || save.busy} />
  );
  return (
    <>
      <SettingRow label="每天整理一次" hint="把当天对话整理成长期记忆">
        <Switch ariaLabel="每天整理一次" checked={draft.dreamingEnabled} disabled={save.busy}
          onChange={(value) => apply('dreamingEnabled', value)} />
      </SettingRow>
      {draft.dreamingEnabled && <SettingRow label="整理时间">{clock('整理时间', 'dreamAt', false)}</SettingRow>}
      <SettingRow label="免打扰" hint="期间的普通通知，结束后合并送达">
        <Switch ariaLabel="免打扰" checked={draft.quietEnabled} disabled={save.busy}
          onChange={(value) => apply('quietEnabled', value)} />
      </SettingRow>
      {draft.quietEnabled && <SettingRow label="时段">
        {clock('免打扰开始', 'quietStart', false)}
        <span className="set-value" aria-hidden="true">–</span>
        {clock('免打扰结束', 'quietEnd', false)}
      </SettingRow>}
      {draft.quietEnabled && draft.quietStart === draft.quietEnd && <InlineAlert tone="warn">开始和结束时间不能相同。</InlineAlert>}
      {save.error && <InlineAlert>{save.error}</InlineAlert>}
    </>
  );
}

export function HouseBotSchedule() {
  const settings = useResource<Schedule>('/v1/assistant/day-settings');
  return (
    <SettingGroup title="作息">
      <LoadNotice {...settings} />
      {settings.data && <ScheduleRows key={settings.data.version} saved={settings.data} reload={settings.reload} />}
    </SettingGroup>
  );
}

export function LongTermMemory() {
  const [showMemory, setMemory] = useState(false);
  const memory = useResource<Get<'/v1/assistant/memory'>>(showMemory ? '/v1/assistant/memory' : null);
  const forget = useWorkbenchAction();
  return (
      <Disclosure summary="长期记忆" className="set-disclosure" open={showMemory} onOpenChange={setMemory}>
        <LoadNotice {...memory} />
        {memory.data?.items.length === 0 && <p className="ai-settings-note">还没有留下记忆。</p>}
        {!!memory.data?.items.length && (
          <ListGroup label="长期记忆">
            {memory.data.items.map((item) => (
              <ListRow
                key={item.id}
                title={item.summary}
                subtitle={
                  <>
                    <span>
                      {kinds[item.kind]} · 置信度 {Math.round(item.confidence * 100)}% ·{' '}
                      {item.lastUsedAt ? '上次使用 ' + beijingDateTimeLabel(item.lastUsedAt) : '尚未使用'}
                    </span>
                    {item.sources.map((source, i) => (
                      <span key={source.href + i}>
                        {' '}
                        · <Link to={source.href}>{source.label}</Link>
                      </span>
                    ))}
                  </>
                }
                actions={
                  <Button
                    size="sm"
                    aria-label="删除这条记忆"
                    disabled={forget.busy}
                    onClick={() =>
                      void forget.run('forget:' + item.id, (key) =>
                        write('DELETE', '/v1/assistant/memory/' + encodeURIComponent(item.id), undefined, { key }),
                      )
                    }
                  >
                    删除
                  </Button>
                }
              />
            ))}
          </ListGroup>
        )}
        {forget.error && (
          <p role="alert" className="ai-settings-error">
            {forget.error}
          </p>
        )}
      </Disclosure>
  );
}
