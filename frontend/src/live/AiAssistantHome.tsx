import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { CalendarDays, CornerDownRight, FileText, TriangleAlert, X } from 'lucide-react';
import type { paths } from '../../../contracts/api-types';
import { Button, IconButton, Spinner } from '../components/ui';
import { actionKey, write } from './api';
import { ATTACHMENT_MAX_BYTES, routeImportFile } from './homeFileRouting';

type Attachment = paths['/v1/ai/assistant/attachments']['post']['responses'][201]['content']['application/json'];
type Chip = { id: string; file: File } & (
  | { route: 'timetable' }
  | { route: 'attachment'; status: 'uploading' }
  | { route: 'attachment'; status: 'failed'; note?: string }
  | { route: 'attachment'; status: 'ready'; attachment: Attachment });

const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
const base64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
  reader.onerror = () => reject(reader.error ?? new Error('read failed'));
  reader.readAsDataURL(file);
});

function chipNote(chip: Chip) {
  if (chip.route === 'timetable') return '课表文件，到课表导入页核对后再导入';
  if (chip.status === 'uploading') return '正在附上';
  if (chip.status === 'failed') return chip.note ?? '没有附上，请移除后重新添加';
  return chip.attachment.modelReadable ? '发送时一起交给小石' : '已附上，小石看不到里面的内容';
}

/**
 * Files handed to 小石 on the HouseBot home: bills go straight to the bill review, timetables are carried to the
 * campus import page, anything else is attached to the next message. Unsent files are removed with their chip.
 */
export function useHomeImport({ onBills, onTimetable }: { onBills: (files: File[]) => void; onTimetable: (file: File) => void }) {
  const [chips, setChips] = useState<Chip[]>([]);
  const [dropping, setDropping] = useState(false);
  const depth = useRef(0);
  const input = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const clear = () => setChips([]);
    window.addEventListener('stonehouse-session-expired', clear);
    return () => window.removeEventListener('stonehouse-session-expired', clear);
  }, []);

  const update = (id: string, next: Chip) => setChips(list => list.map(chip => chip.id === id ? next : chip));
  async function attach(id: string, file: File) {
    if (file.size > ATTACHMENT_MAX_BYTES) return update(id, { id, file, route: 'attachment', status: 'failed', note: '超过 8 MB，没有附上' });
    try {
      const attachment = await write<Attachment>('POST', '/v1/ai/assistant/attachments', { name: file.name, data: await base64(file) }, { refresh: false });
      update(id, { id, file, route: 'attachment', status: 'ready', attachment });
    } catch (err) {
      update(id, { id, file, route: 'attachment', status: 'failed', note: err instanceof Error && err.message ? err.message : undefined });
    }
  }

  async function take(files: File[]) {
    if (!files.length) return;
    const routed = await Promise.all(files.map(async file => ({ file, route: await routeImportFile(file) })));
    const bills = routed.filter(item => item.route === 'bill').map(item => item.file);
    if (bills.length) onBills(bills);
    const added: Chip[] = routed.flatMap(({ file, route }): Chip[] => route === 'bill' ? []
      : route === 'timetable' ? [{ id: actionKey(), file, route }] : [{ id: actionKey(), file, route, status: 'uploading' }]);
    setChips(list => [...list, ...added]);
    for (const chip of added) if (chip.route === 'attachment') void attach(chip.id, chip.file);
  }

  const dropProps = {
    onDragEnter: (event: DragEvent) => { if (!hasFiles(event)) return; event.preventDefault(); depth.current++; setDropping(true); },
    onDragOver: (event: DragEvent) => { if (hasFiles(event)) event.preventDefault(); },
    onDragLeave: (event: DragEvent) => { if (!hasFiles(event)) return; depth.current = Math.max(0, depth.current - 1); if (!depth.current) setDropping(false); },
    onDrop: (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth.current = 0;
      setDropping(false);
      void take(Array.from(event.dataTransfer.files));
    },
  };

  function remove(chip: Chip) {
    setChips(list => list.filter(item => item.id !== chip.id));
    if (chip.route === 'attachment' && chip.status === 'ready')
      void write('DELETE', '/v1/ai/assistant/attachments/' + encodeURIComponent(chip.attachment.id), undefined, { refresh: false }).catch(() => undefined);
  }
  const ready = chips.flatMap(chip => chip.route === 'attachment' && chip.status === 'ready' ? [chip.attachment.id] : []);
  /** After a reply arrives, the files it carried leave the composer; they now belong to the conversation. */
  const sent = (ids: string[]) => setChips(list => list.filter(chip => !(chip.route === 'attachment' && chip.status === 'ready' && ids.includes(chip.attachment.id))));

  const view: ReactNode = <>
    <label className="sr-only">要交给小石的文件
      <input ref={input} type="file" multiple tabIndex={-1}
        onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; void take(files); }} />
    </label>
    {chips.length > 0 && <ul className="ai-file-chips" aria-label="交给小石的文件">
      {chips.map(chip => <li key={chip.id} className={'ai-file-chip is-' + (chip.route === 'timetable' ? 'timetable' : chip.status)}>
        {chip.route === 'timetable' ? <CalendarDays size={16} aria-hidden="true" />
          : chip.status === 'uploading' ? <Spinner label={'正在附上「' + chip.file.name + '」'} />
          : chip.status === 'failed' ? <TriangleAlert size={16} aria-hidden="true" /> : <FileText size={16} aria-hidden="true" />}
        <span className="ai-file-chip-text">
          <span className="ai-file-chip-name">{chip.file.name}</span>
          <span className="ai-file-chip-note">{chipNote(chip)}</span>
        </span>
        {chip.route === 'timetable' && <Button size="sm" onClick={() => { remove(chip); onTimetable(chip.file); }}>去核对课表</Button>}
        <IconButton size="sm" icon={X} label={'移除「' + chip.file.name + '」'} tooltip={false} onClick={() => remove(chip)} />
      </li>)}
    </ul>}
  </>;

  return {
    pick: () => input.current?.click(), view, dropping, dropProps,
    attachmentIds: ready, uploading: chips.some(chip => chip.route === 'attachment' && chip.status === 'uploading'), sent,
  };
}

/** Three starters above an empty HouseBot composer; a tap sends at once. */
export function HomePrompts({ prompts, disabled, onPick }: { prompts: string[]; disabled: boolean; onPick: (prompt: string) => void }) {
  return <ul className="ai-home-prompts" aria-label="试试问小石">
    {prompts.map(prompt => <li key={prompt}>
      <button type="button" className="ai-suggestion" disabled={disabled} onClick={() => onPick(prompt)}>
        <CornerDownRight size={15} aria-hidden="true" /><span>{prompt}</span>
      </button>
    </li>)}
  </ul>;
}
