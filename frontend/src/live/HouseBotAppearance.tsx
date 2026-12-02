import { useState } from 'react';
import { Button, Segmented, Sheet } from '../components/ui';
import { type Get, write } from './api';
import { useWorkbenchAction } from './WorkbenchShared';

export type Look = Get<'/v1/settings'>['housebot'];
export const defaultLook: Look = { color: 'clay', expression: 'smile', accessories: [] };
const colors = [{ value: 'clay', label: '陶土' }, { value: 'moss', label: '青苔' }, { value: 'slate', label: '石青' }] as const;
const expressions = [{ value: 'smile', label: '微笑' }, { value: 'sleepy', label: '眯眼' }, { value: 'happy', label: '弯弯眼' }] as const;
const accessories = [{ value: 'sprout', label: '小芽发夹' }, { value: 'pin', label: '星星徽章' }] as const;

/** How 小石 is announced, whichever way it is drawn. */
export type NightActivity = 'idle' | 'dreaming' | 'urgent';
export const pebbleLabel = (count: number, working: boolean, activity?: NightActivity) => activity === 'urgent' ? '小石有紧急提醒' : activity === 'dreaming' ? '小石正在夜间整理' : count ? `捧着 ${count} 份成品的小石` : working ? '正在忙的小石' : '小石';

export function HouseBotFigure({ look, count = 0, working = false, activity }: { look: Look; count?: number; working?: boolean; activity?: NightActivity }) {
  const pose = count > 1 ? 'two' : count === 1 ? 'one' : 'idle';
  return <span className={'housebot-figure' + (working ? ' is-working' : '')} role="img" aria-label={pebbleLabel(count, working, activity)}>
    <img className="housebot-sprite" src={'/housebot/' + pose + '.webp'} width="277" height="393" alt="" />
    {look.color !== 'clay' && <img className={'housebot-roof roof-' + look.color} src="/housebot/idle.webp" alt="" />}
    {look.expression !== 'smile' && <img className="housebot-eyes" src={'/housebot/eyes-' + look.expression + '.webp'} alt="" />}
    {activity === 'dreaming' && <img className="housebot-eyes" src="/housebot/eyes-sleepy.webp" alt="" />}
    {activity === 'urgent' && <span className="housebot-urgent-mark" aria-hidden="true">!</span>}
    {look.accessories.map(item => <img key={item} className={'housebot-accessory accessory-' + item} src={'/housebot/' + item + '.webp'} alt="" />)}
  </span>;
}

export function HouseBotAppearance({ look, onClose, onDraft, side = false }: {
  look: Look; onClose: () => void;
  /** Live preview on the stage while choosing; called with null when the sheet closes. */
  onDraft?: (look: Look | null) => void;
  side?: boolean;
}) {
  const [draft, setDraftState] = useState(look);
  const setDraft = (next: Look) => { setDraftState(next); onDraft?.(next); };
  const close = () => { onDraft?.(null); onClose(); };
  const save = useWorkbenchAction();
  const changeAccessory = (value: Look['accessories'][number]) => setDraft({ ...draft,
    accessories: draft.accessories.includes(value) ? draft.accessories.filter(item => item !== value) : [...draft.accessories, value] });
  return <Sheet title="给小石换装扮" placement={side ? 'side' : 'center'} onClose={close} footer={<Button variant="primary" busy={save.busy} onClick={() =>
    void save.run(JSON.stringify(draft), key => write('PATCH', '/v1/settings', { housebot: draft }, { key }), close)}>保存装扮</Button>}>
    <div className="housebot-wardrobe">
      <div className="housebot-preview"><HouseBotFigure look={draft} /></div>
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
