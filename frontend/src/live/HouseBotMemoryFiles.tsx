import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Disclosure, ListGroup, ListRow } from '../components/ui';
import { beijingDateTimeLabel } from '../utils/dateTime';
import { ApiError, type Get, useResource, write } from './api';
import { LoadNotice, useWorkbenchAction } from './WorkbenchShared';

type MemoryFile = Get<'/v1/assistant/memory-files'>['items'][number];

const folders = [
  ['playbooks', '工作习惯'],
  ['lessons', '修订经验'],
  ['projects', '项目'],
  ['entities', '人和事物'],
] as const;

// `/memories/<folder>/<name>.md` → `<folder>`; the overview sits at the root as tier 1.
const folderOf = (path: string) => path.split('/')[2] ?? '';

function groupFiles(items: MemoryFile[]) {
  const overview = items.filter((item) => item.tier === 1);
  const topics = items.filter((item) => item.tier === 2);
  const known = new Set<string>(folders.map(([folder]) => folder));
  const groups: { label: string; items: MemoryFile[] }[] = folders.map(([folder, label]) => ({
    label,
    items: topics.filter((item) => folderOf(item.path) === folder),
  }));
  groups.push({ label: '其他', items: topics.filter((item) => !known.has(folderOf(item.path))) });
  return { overview, groups: groups.filter((group) => group.items.length > 0) };
}

// Several bullets often cite the same page; list each link once.
const distinctSources = (sources: MemoryFile['sources']) => [
  ...new Map(sources.map((source) => [source.href, source])).values(),
];

function MemoryFileRow({
  item,
  confirming,
  busy,
  onAsk,
  onCancel,
  onForget,
}: {
  item: MemoryFile;
  confirming: boolean;
  busy: boolean;
  onAsk: () => void;
  onCancel: () => void;
  onForget: () => void;
}) {
  return (
    <div role="group" aria-label={item.title}>
      <ListRow
        title={item.title}
        subtitle={
          <>
            <span>
              {item.path} · 置信度 {Math.round(item.confidence * 100)}% · 用到 {item.recallHits} 次 ·{' '}
              {item.lastUsedAt ? '上次使用 ' + beijingDateTimeLabel(item.lastUsedAt) : '尚未使用'}
            </span>
            <br />
            <span>更新于 {beijingDateTimeLabel(item.updatedAt)}</span>
            {distinctSources(item.sources).map((source) => (
              <span key={source.href}>
                {' '}
                · <Link to={source.href}>{source.label}</Link>
              </span>
            ))}
          </>
        }
        actions={
          !confirming && (
            <Button size="sm" variant="ghost" aria-label={'忘记「' + item.title + '」'} disabled={busy} onClick={onAsk}>
              忘记
            </Button>
          )
        }
      />
      <Disclosure summary="查看内容" defaultOpen={item.tier === 1}>
        <div className="card-subtle wb-body">{item.content}</div>
      </Disclosure>
      {confirming && (
        <>
          <p role="status" className="ai-settings-note">
            忘记「{item.title}」后无法恢复，之后的整理也不会再写回这些内容。
          </p>
          <div className="ui-form-actions">
            <Button size="sm" autoFocus disabled={busy} onClick={onCancel}>
              取消
            </Button>
            <Button size="sm" variant="danger" busy={busy} onClick={onForget}>
              确认忘记
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

export function HouseBotMemoryFiles() {
  const [open, setOpen] = useState(false);
  const [forgetting, setForgetting] = useState<string | null>(null);
  const files = useResource<Get<'/v1/assistant/memory-files'>>(open ? '/v1/assistant/memory-files' : null);
  const forget = useWorkbenchAction();
  const { overview, groups } = groupFiles(files.data?.items ?? []);

  const remove = (path: string) =>
    void forget.run(
      'forget-file:' + path,
      (key) =>
        write('DELETE', '/v1/assistant/memory-files?path=' + encodeURIComponent(path), undefined, { key }),
      () => setForgetting(null),
      (cause) => {
        if (cause instanceof ApiError && [400, 404].includes(cause.status)) {
          setForgetting(null);
          files.reload();
        }
      },
    );

  const row = (item: MemoryFile) => (
    <MemoryFileRow
      key={item.path}
      item={item}
      confirming={forgetting === item.path}
      busy={forget.busy}
      onAsk={() => {
        forget.clearError();
        setForgetting(item.path);
      }}
      onCancel={() => setForgetting(null)}
      onForget={() => remove(item.path)}
    />
  );

  return (
    <Disclosure
      summary="记忆目录"
      className="set-disclosure"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setForgetting(null);
        forget.clearError();
      }}
    >
      <LoadNotice {...files} />
      {files.data?.items.length === 0 && <p className="ai-settings-note">还没有整理出记忆文件。</p>}
      {!!files.data?.items.length && (
        <>
          <p className="ai-settings-note">忘记后同样的内容不会再被写回。</p>
          {overview.length > 0 && <ListGroup label="总览">{overview.map(row)}</ListGroup>}
          {groups.map((group) => (
            <div key={group.label}>
              <h4>{group.label}</h4>
              <ListGroup label={group.label}>{group.items.map(row)}</ListGroup>
            </div>
          ))}
        </>
      )}
      {forget.error && (
        <p role="alert" className="ai-settings-error">
          {forget.error}
        </p>
      )}
    </Disclosure>
  );
}
