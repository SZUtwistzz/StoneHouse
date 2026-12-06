import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Checkbox, Disclosure, ListGroup, ListRow, TimePicker } from '../components/ui';
import { beijingDateTimeLabel } from '../utils/dateTime';
import { ApiError, type Get, useResource, write } from './api';
import { HouseBotMemoryFiles } from './HouseBotMemoryFiles';
import { LoadNotice, useWorkbenchAction } from './WorkbenchShared';

type Schedule = Get<'/v1/assistant/day-settings'>;
const kinds = { playbook: '工作习惯', knowledge_link: '资料关联', lesson: '修订经验' };

function ScheduleForm({ saved, reload }: { saved: Schedule; reload: () => void }) {
  const [draft, setDraft] = useState(saved);
  const save = useWorkbenchAction();
  const changed =
    draft.dreamingEnabled !== saved.dreamingEnabled ||
    draft.dreamAt !== saved.dreamAt ||
    draft.quietEnabled !== saved.quietEnabled ||
    draft.quietStart !== saved.quietStart ||
    draft.quietEnd !== saved.quietEnd;
  const set = <K extends keyof Schedule>(key: K, value: Schedule[K]) => setDraft((prev) => ({ ...prev, [key]: value }));
  const clock = (label: string, key: 'dreamAt' | 'quietStart' | 'quietEnd', disabled: boolean) => (
    <div className="field">
      <span className="field-label">{label}</span>
      <TimePicker
        value={draft[key]}
        onChange={(value) => set(key, value)}
        ariaLabel={label}
        disabled={disabled || save.busy}
      />
    </div>
  );
  return (
    <form
      className="ai-settings-block"
      onSubmit={(event) => {
        event.preventDefault();
        const { version, ...patch } = draft;
        void save.run(
          JSON.stringify(draft),
          (key) => write('PATCH', '/v1/assistant/day-settings', patch, { key, version }),
          undefined,
          (error) => {
            if (error instanceof ApiError && error.status === 412) reload();
          },
        );
      }}
    >
      <Checkbox
        checked={draft.dreamingEnabled}
        onChange={(value) => set('dreamingEnabled', value)}
        disabled={save.busy}
      >
        每天整理一次
      </Checkbox>
      <div className="ai-settings-fields">{clock('整理时间', 'dreamAt', !draft.dreamingEnabled)}</div>
      <Checkbox checked={draft.quietEnabled} onChange={(value) => set('quietEnabled', value)} disabled={save.busy}>
        启用免打扰
      </Checkbox>
      <div className="ai-settings-fields">
        {clock('免打扰开始', 'quietStart', !draft.quietEnabled)}
        {clock('免打扰结束', 'quietEnd', !draft.quietEnabled)}
      </div>
      <p className="ai-settings-note">
        时间均为北京时间。普通通知在免打扰结束后合并送达，临近变动与持续故障可即时提醒。
      </p>
      {draft.quietStart === draft.quietEnd && <p role="status">请选择不同的开始和结束时间。</p>}
      {save.error && (
        <p role="alert" className="ai-settings-error">
          {save.error}
        </p>
      )}
      <div className="ai-settings-actions">
        <Button type="submit" disabled={!changed || draft.quietStart === draft.quietEnd} busy={save.busy}>
          保存时间设置
        </Button>
      </div>
    </form>
  );
}

export function HouseBotDaySettings() {
  const [showTime, setTime] = useState(false),
    [showMemory, setMemory] = useState(false);
  const settings = useResource<Schedule>(showTime ? '/v1/assistant/day-settings' : null);
  const memory = useResource<Get<'/v1/assistant/memory'>>(showMemory ? '/v1/assistant/memory' : null);
  const forget = useWorkbenchAction();
  return (
    <>
      <Disclosure summary="夜间整理与免打扰" open={showTime} onOpenChange={setTime}>
        <LoadNotice {...settings} />
        {settings.data && <ScheduleForm key={settings.data.version} saved={settings.data} reload={settings.reload} />}
      </Disclosure>
      <Disclosure summary="长期记忆" open={showMemory} onOpenChange={setMemory}>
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
      <HouseBotMemoryFiles />
    </>
  );
}
