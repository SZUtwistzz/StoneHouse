import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { CalendarDays, CornerDownRight, FileQuestion, X } from 'lucide-react';
import { Button, IconButton } from '../components/ui';
import { actionKey } from './api';
import { HOME_IMPORT_ACCEPT, routeImportFile } from './homeFileRouting';

type Chip = { id: string; file: File; route: 'timetable' | 'unsupported' };

const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');

/**
 * Files handed to 小石 on the HouseBot home: bills go straight to the bill review, timetables are carried to the
 * campus import page, anything else gets one honest line. Files stay in memory and are dropped on logout.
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

  async function take(files: File[]) {
    if (!files.length) return;
    const routed = await Promise.all(files.map(async file => ({ file, route: await routeImportFile(file) })));
    const bills = routed.filter(item => item.route === 'bill').map(item => item.file);
    if (bills.length) onBills(bills);
    setChips(routed.flatMap(item => item.route === 'bill' ? [] : [{ id: actionKey(), file: item.file, route: item.route }]));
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

  const remove = (id: string) => setChips(list => list.filter(chip => chip.id !== id));
  const view: ReactNode = <>
    <label className="sr-only">要导入的文件
      <input ref={input} type="file" multiple accept={HOME_IMPORT_ACCEPT} tabIndex={-1}
        onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; void take(files); }} />
    </label>
    {chips.length > 0 && <ul className="ai-file-chips" aria-label="交给小石的文件">
      {chips.map(chip => <li key={chip.id} className={'ai-file-chip is-' + chip.route}>
        {chip.route === 'timetable' ? <CalendarDays size={16} aria-hidden="true" /> : <FileQuestion size={16} aria-hidden="true" />}
        <span className="ai-file-chip-text">
          <span className="ai-file-chip-name">{chip.file.name}</span>
          <span className="ai-file-chip-note">{chip.route === 'timetable' ? '课表文件，到课表导入页核对后再导入' : '小石还看不懂这类文件，没有保存'}</span>
        </span>
        {chip.route === 'timetable' && <Button size="sm" onClick={() => { remove(chip.id); onTimetable(chip.file); }}>去核对课表</Button>}
        <IconButton size="sm" icon={X} label={'移除「' + chip.file.name + '」'} tooltip={false} onClick={() => remove(chip.id)} />
      </li>)}
    </ul>}
  </>;

  return { pick: () => input.current?.click(), view, dropping, dropProps };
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
