import { useState } from 'react';
import { Button, Segmented, Sheet } from '../components/ui';
import { write } from './api';
import { Pebble } from './housebot/Pebble';
import type { Look } from './housebot/PebbleActor';
import { useWorkbenchAction } from './WorkbenchShared';

export type { Look };
export const defaultLook: Look = { color: 'clay', expression: 'smile', accessories: [] };
const colors = [{ value: 'clay', label: '陶土' }, { value: 'moss', label: '青苔' }, { value: 'slate', label: '石青' }] as const;
const expressions = [{ value: 'smile', label: '微笑' }, { value: 'sleepy', label: '眯眼' }, { value: 'happy', label: '弯弯眼' }] as const;
const accessories = [{ value: 'sprout', label: '小芽发夹' }, { value: 'pin', label: '星星徽章' }] as const;

export function HouseBotAppearance({ look, onClose, onDraft, side = false }: {
  look: Look; onClose: () => void;
  /** Live preview on the stage while choosing; called with null when the sheet closes. */
  onDraft?: (look: Look | null) => void;
  side?: boolean;
}) {
  const [draft, setDraftState] = useState(look);
  const [preview, setPreview] = useState<HTMLDivElement | null>(null);
  const setDraft = (next: Look) => { setDraftState(next); onDraft?.(next); };
  const close = () => { onDraft?.(null); onClose(); };
  const save = useWorkbenchAction();
  const changeAccessory = (value: Look['accessories'][number]) => setDraft({ ...draft,
    accessories: draft.accessories.includes(value) ? draft.accessories.filter(item => item !== value) : [...draft.accessories, value] });
  return <Sheet title="给小石换装扮" placement={side ? 'side' : 'center'} onClose={close} footer={<Button variant="primary" busy={save.busy} onClick={() =>
    void save.run(JSON.stringify(draft), key => write('PATCH', '/v1/settings', { housebot: draft }, { key }), close)}>保存装扮</Button>}>
    <div className="housebot-wardrobe">
      <div className="housebot-preview" ref={setPreview} />
      <Pebble host={preview} mode="preview" look={draft} deliveries={0} working={false} sending={false} running={false}
        hour={12} dateKey="" ready={false} onReceive={() => {}} />
      <div className="housebot-options">
        <div><h3>屋顶颜色</h3><Segmented label="屋顶颜色" options={[...colors]} value={draft.color} onChange={color => setDraft({ ...draft, color })} /></div>
        <div><h3>平时的表情</h3><Segmented label="平时的表情" options={[...expressions]} value={draft.expression} onChange={expression => setDraft({ ...draft, expression })} /></div>
        <div><h3>配件</h3><div className="housebot-accessories">{accessories.map(item => <Button key={item.value} size="sm"
          variant={draft.accessories.includes(item.value) ? 'soft' : 'secondary'} aria-pressed={draft.accessories.includes(item.value)}
          onClick={() => changeAccessory(item.value)}><img width="19" height="19" src={'/housebot/' + item.value + '.webp'} alt="" />{item.label}</Button>)}</div></div>
        {save.error && <p role="alert" className="wb-error">{save.error}</p>}
      </div>
    </div>
  </Sheet>;
}
