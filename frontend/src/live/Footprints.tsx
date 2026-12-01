import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Footprints, MapPin, Plus, Route } from 'lucide-react';
import { useResource, write, type Get } from './api';
import { ActionLink, ErrorText, Field, Heading, Result, useCreate, useSubmit } from './LifeUI';
import { Button, DatePicker, IconButton, ListGroup, ListRow, Presence, Section, Segmented, Sheet, SourceLine, type PickerPreset } from '../components/ui';
import { DayMap, type DayFocus } from '../components/footprints/FootprintMapHost';
import { Timeline } from '../components/footprints/Timeline';
import { addDays } from '../utils/dateLabel';
import { useServerNow } from './clock';
import { AtlasSection } from './FootprintsAtlas';
import '../components/footprints/footprints.css';

type Day = Get<'/v1/life/footprints/day'>;
type Stay = Day['stays'][number];
type Places = Get<'/v1/life/footprints/places'>;

const DAY_PATH = '/v1/life/footprints/day';

const RECENT_DAYS: PickerPreset[] = [
  { label: '今天', value: ({ today }) => today },
  { label: '昨天', value: ({ today }) => addDays(today, -1) },
];

export function FootprintsPage() {
  const [params, setParams] = useSearchParams();
  const date = params.get('date');
  const path = DAY_PATH + (date ? '?date=' + encodeURIComponent(date) : '');
  const placeId=params.get('place');
  const places=useResource<Places>(placeId?'/v1/life/footprints/places':null);
  const day = useResource<Day>(placeId?null:path);
  const d = day.data;
  const go = (next: string | null) => {
    const q = new URLSearchParams(params);
    if (next) q.set('date', next); else q.delete('date');
    setParams(q);
  };
  if(placeId) return <div className="records fp-page">
    <Heading title="我的地点"><ActionLink to="/footprints">返回足迹</ActionLink></Heading>
    <Result resource={places}>{v=>{
      const place=v.items.find(p=>p.id===placeId);
      return place?<ListGroup label="地点记录"><ListRow title={place.name}
        subtitle={place.kindLabel} meta={place.blur?'位置已模糊':undefined} /></ListGroup>:
        <p role="status">这个地点已移除。</p>;
    }}</Result>
  </div>;
  const nav = d && <div className="fp-daynav">
    <IconButton label="前一天" icon={ChevronLeft} disabled={!d.prevDate} onClick={() => go(d.prevDate)} />
    {!d.isToday && <Button size="sm" onClick={() => go(null)}>今天</Button>}
    <IconButton label="后一天" icon={ChevronRight} disabled={!d.nextDate} onClick={() => go(d.nextDate)} />
    <ActionLink to="/health">健康</ActionLink>
  </div>;
  return <div className="records fp-page">
    <Heading title="足迹" detail={d ? `${d.dateLabel} ${d.weekdayLabel}` : undefined}>{nav}</Heading>
    <Result resource={day}>{v => <DayView key={v.date} day={v} />}</Result>
    <AtlasSection />
  </div>;
}

const ORDER_KEY = 'stonehouse.ui.footprints.newestFirst';

function DayView({ day }: { day: Day }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [naming, setNaming] = useState<Stay | null>(null);
  const [adding, setAdding] = useState(false);
  const [newestFirst, setNewestFirst] = useState(() => {
    try { return localStorage.getItem(ORDER_KEY) !== '0'; } catch { return true; }
  });
  const toggleOrder = () => setNewestFirst(v => {
    try { localStorage.setItem(ORDER_KEY, v ? '0' : '1'); } catch { /* private mode */ }
    return !v;
  });
  const hasLocations = day.track.segments.length > 0 || day.stays.length > 0 || day.halos.length > 0;
  const mapLabel = hasLocations
    ? `${day.dateLabel}的路线，${day.placesCount} 个地点${day.halos.length ? '，宿舍和家附近已模糊' : ''}`
    : '深圳地图';
  const focus: DayFocus = useMemo(() => {
    if (!selected) return null;
    if (day.stays.some(s => s.id === selected)) return { kind: 'stay', id: selected };
    const move = day.moves.find(m => m.id === selected);
    if (!move) return null;
    const segments = day.track.segments.flatMap((sg, i) => {
      const start = sg.points[0]?.[0] ?? -1;
      return start >= move.fromMinute - 0.5 && start <= move.toMinute + 0.5 ? [i] : [];
    });
    return { kind: 'move', segments };
  }, [selected, day]);
  const select = (_kind: 'stay' | 'move', id: string) => setSelected(cur => (cur === id ? null : id));

  return <div className="fp-today">
    <section className="fp-mapcol" aria-label={hasLocations ? '这一天走过的路' : '地图'}>
      <DayMap day={day} focus={focus} onPickStay={id => setSelected(id)} label={mapLabel} />
    </section>

    <div className="fp-side">
      <span className="fp-grabber" aria-hidden="true" />
      <DayStats day={day} />
      {!hasLocations && <p className="fp-quiet" role="status">这一天没有位置记录</p>}
      {(day.stays.length > 0 || day.moves.length > 0) && <Timeline stays={day.stays} moves={day.moves} newestFirst={newestFirst} onToggleOrder={toggleOrder}
        selected={selected} onSelect={select} onRename={s => setNaming(day.stays.find(x => x.id === s.id) ?? null)} />}
      <Section title="记下的地点" action={<Button size="sm" variant="ghost" icon={Plus} onClick={() => setAdding(true)}>记一个地点</Button>}>
        {day.visits.length
          ? <ListGroup label="记下的地点">{day.visits.map(v => <ListRow key={v.id} title={v.place} subtitle={v.detail || undefined} meta={v.sourceLabel} />)}</ListGroup>
          : <p className="fp-quiet">没有手动记下的地点。</p>}
      </Section>
      {day.source && <div className="fp-source"><SourceLine source={day.source.label} updatedLabel={day.source.updatedLabel ?? undefined} /></div>}
    </div>

    <Presence>
      {naming && <PlaceSheet key={naming.id} stay={naming} onClose={() => setNaming(null)} />}
      {adding && <VisitSheet key="visit" date={day.date} onClose={() => setAdding(false)} />}
    </Presence>
  </div>;
}

/** Three numbers, like a glance at the day: steps, how far you moved, how many places. */
function DayStats({ day }: { day: Day }) {
  const steps = day.steps;
  const left = steps != null ? day.goalSteps - steps : null;
  return <div className="fp-stats3">
    <div className="fp-stat">
      <span className="fp-stat-value tabular">{steps != null ? steps.toLocaleString('en-US') : '—'}</span>
      <span className="fp-stat-label"><Footprints size={13} aria-hidden="true" />步</span>
      <span className="fp-stat-note">{steps == null ? '没有步数记录' : left != null && left > 0 ? `距目标还差 ${left.toLocaleString('en-US')}` : '已达成目标'}</span>
    </div>
    <div className="fp-stat">
      <span className="fp-stat-value tabular">{day.movedLabel.replace(' 公里', '')}<small>公里</small></span>
      <span className="fp-stat-label"><Route size={13} aria-hidden="true" />移动</span>
    </div>
    <div className="fp-stat">
      <span className="fp-stat-value tabular">{day.placesCount}</span>
      <span className="fp-stat-label"><MapPin size={13} aria-hidden="true" />个地点</span>
    </div>
  </div>;
}

const KIND_OPTIONS = [
  { value: 'custom' as const, label: '我的地点' },
  { value: 'dorm' as const, label: '宿舍' },
  { value: 'home' as const, label: '家' },
];

function PlaceSheet({ stay, onClose }: { stay: Stay; onClose: () => void }) {
  const places = useResource<Places>(stay.placeId ? '/v1/life/footprints/places' : null);
  const place = places.data?.items.find(p => p.id === stay.placeId) ?? null;
  const [name, setName] = useState(stay.placeKind === 'mine' ? stay.name : '');
  const [kind, setKind] = useState<'custom' | 'dorm' | 'home'>('custom');
  const submit = useSubmit();
  const create = useCreate();
  useEffect(() => { if (place) setKind(place.kind); }, [place]);
  const save = (e: FormEvent) => {
    e.preventDefault();
    void submit.run(async () => {
      if (place) await write('PATCH', `/v1/life/footprints/places/${encodeURIComponent(place.id)}`, { name: name.trim(), kind }, { version: place.version });
      else await create('/v1/life/footprints/places', { name: name.trim(), center: stay.center, kind });
      onClose();
    });
  };
  const blurred = kind !== 'custom';
  return <Sheet title={place ? '改名' : '记为我的地点'} onClose={onClose} footer={<>
    <Button onClick={onClose}>取消</Button>
    <Button variant="primary" type="submit" form="fp-place-form" busy={submit.busy} disabled={!name.trim() || (!!stay.placeId && !place)}>保存</Button>
  </>}>
    <form id="fp-place-form" className="fp-form" onSubmit={save}>
      <Field title="名称"><input className="input" required maxLength={40} value={name} placeholder={stay.placeKind === 'mine' ? undefined : stay.name} onChange={e => setName(e.target.value)} data-autofocus /></Field>
      <Segmented label="类型" options={KIND_OPTIONS} value={kind} onChange={setKind} />
      <p className="fp-quiet">{blurred ? '家和宿舍附近的路线只显示为一团光晕，具体位置不会出现在页面和分享图里。' : '以后在这附近停留时，会直接用这个名字。'}</p>
      <ErrorText text={submit.error} />
    </form>
  </Sheet>;
}

function VisitSheet({ date, onClose }: { date: string; onClose: () => void }) {
  const today = useServerNow()?.slice(0, 10);
  const [when, setWhen] = useState(date);
  const [place, setPlace] = useState('');
  const [detail, setDetail] = useState('');
  const submit = useSubmit();
  const create = useCreate();
  const add = (e: FormEvent) => {
    e.preventDefault();
    void submit.run(async () => {
      await create('/v1/life/footprints', { date: when || undefined, place: place.trim(), detail });
      onClose();
    });
  };
  const presets = useMemo(() => RECENT_DAYS, []);
  return <Sheet title="记一个地点" onClose={onClose} footer={<>
    <Button onClick={onClose}>取消</Button>
    <Button variant="primary" type="submit" form="fp-visit-form" busy={submit.busy} disabled={!place.trim()}>添加记录</Button>
  </>}>
    <form id="fp-visit-form" className="fp-form" onSubmit={add}>
      <Field title="日期"><DatePicker value={when} today={today} max={today} presets={presets} placeholder="今天" onChange={setWhen} /></Field>
      <Field title="地点名称"><input className="input" required maxLength={100} value={place} onChange={e => setPlace(e.target.value)} placeholder="例如图书馆" data-autofocus /></Field>
      <Field title="补充说明"><input className="input" maxLength={200} value={detail} onChange={e => setDetail(e.target.value)} /></Field>
      <ErrorText text={submit.error} />
    </form>
  </Sheet>;
}
