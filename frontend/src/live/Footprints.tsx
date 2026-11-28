import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, MapPin, MoreHorizontal, Pencil, Plus } from 'lucide-react';
import { useResource, write, type Get } from './api';
import { ActionLink, ErrorText, Field, Heading, Result, useCreate, useSubmit } from './LifeUI';
import { Button, DatePicker, EmptyState, IconButton, ListGroup, ListRow, Menu, Presence, Section, Segmented, Sheet, SourceLine, StatTile, type PickerPreset } from '../components/ui';
import { DayMap } from '../components/footprints/DayMap';
import { DayTimeline } from '../components/footprints/DayTimeline';
import { hm, routeSpan, timeColor } from '../components/footprints/time';
import { useMotionAllowed } from '../components/homelab/marks';
import { addDays } from '../utils/dateLabel';
import { useServerNow } from './clock';
import { AtlasSection } from './FootprintsAtlas';
import '../components/footprints/footprints.css';

type Day = Get<'/v1/life/footprints/day'>;
type Stay = Day['stays'][number];
type Places = Get<'/v1/life/footprints/places'>;

const DAY_PATH = '/v1/life/footprints/day';
const PLAY_MS = 7000;

const RECENT_DAYS: PickerPreset[] = [
  { label: '今天', value: ({ today }) => today },
  { label: '昨天', value: ({ today }) => addDays(today, -1) },
];

export function FootprintsPage() {
  const [params, setParams] = useSearchParams();
  const date = params.get('date');
  const path = DAY_PATH + (date ? '?date=' + encodeURIComponent(date) : '');
  const day = useResource<Day>(path);
  const d = day.data;
  const go = (next: string | null) => {
    const q = new URLSearchParams(params);
    if (next) q.set('date', next); else q.delete('date');
    setParams(q);
  };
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

/** The stay at `minute`; after the last movement of the day you're still at the last stay. */
function stayAt(stays: Stay[], minute: number, routeEnd: number): Stay | null {
  const hit = stays.find(s => minute >= s.startMinute && minute <= s.endMinute);
  if (hit) return hit;
  const last = stays.at(-1);
  return last && minute > last.endMinute && last.endMinute >= routeEnd - 1 ? last : null;
}

function DayView({ day }: { day: Day }) {
  const motion = useMotionAllowed();
  const span = routeSpan(day.track);
  const max = day.nowMinute ?? 1439;
  const [minute, setMinute] = useState(max);
  const [playing, setPlaying] = useState(false);
  const [naming, setNaming] = useState<Stay | null>(null);
  const [adding, setAdding] = useState(false);
  const active = stayAt(day.stays, minute, span?.[1] ?? 0);
  const hasRoute = day.track.segments.length > 0 || day.stays.length > 0;
  const minuteRef = useRef(minute);
  minuteRef.current = minute;

  useEffect(() => {
    if (!playing) return;
    const start = span ? Math.floor(span[0]) : 0;
    const from = minuteRef.current >= max - 1 ? start : minuteRef.current;
    const duration = PLAY_MS * Math.max(0.15, (max - from) / Math.max(1, max - start));
    const t0 = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const f = Math.min(1, (t - t0) / duration);
      setMinute(Math.round(from + (max - from) * f));
      if (f < 1) raf = requestAnimationFrame(tick);
      else setPlaying(false);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  const togglePlay = () => {
    if (!motion) { setMinute(max); return; }
    setPlaying(p => !p);
  };
  const scrub = (m: number) => { setPlaying(false); setMinute(m); };
  const where = active ? `${active.name} · ${active.durationLabel}` : minute < (span?.[0] ?? 0) ? '还没出门' : '在路上';
  const moving = day.track.segments.length > 0;

  return <div className="fp-today">
    <section className="fp-window" aria-label="这一天走过的路">
      {hasRoute
        ? <DayMap day={day} minute={minute} activeStay={active?.id ?? null} live={motion && day.isToday && minute === max && !playing}
            label={`${day.dateLabel}的路线，停留 ${day.stays.length} 处${day.halos.length ? '，宿舍和家附近已模糊' : ''}`} />
        : <div className="fp-map fp-map--empty"><EmptyState icon={MapPin} title="这一天没有位置记录" description="开启位置记录后，走过的路会按时间画在这里。" /></div>}
      <div className="fp-window-head" aria-live="polite">
        <span className="fp-clock tabular">{hm(minute)}</span>
        <span className="fp-where">{active?.course ? `${active.course.title} · ${active.course.room}` : where}</span>
      </div>
      {moving && <DayTimeline minute={minute} max={max} now={day.nowMinute} hours={day.hours} stays={day.stays} playing={playing}
        valueText={`${hm(minute)}，${active ? active.name : where}`} onChange={scrub} onTogglePlay={togglePlay} />}
    </section>

    <div className="fp-side">
      <span className="fp-grabber" aria-hidden="true" />
      <StepsBlock day={day} />
      {day.stays.length > 0 && <Section title="停留">
        <ListGroup label="停留的地方">{day.stays.map(s => <ListRow key={s.id}
          leading={<svg className="fp-dot" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="5" fill={timeColor(s.startMinute)} /></svg>}
          title={s.name}
          subtitle={s.course ? `${s.course.title} · ${s.course.room} · ${s.timeLabel}` : s.timeLabel}
          meta={s.durationLabel}
          selected={active?.id === s.id}
          label={`${s.name}，${s.timeLabel}，${s.durationLabel}`}
          onClick={() => scrub(Math.round((s.startMinute + s.endMinute) / 2))}
          actions={<Menu triggerLabel={`${s.name}的操作`} align="end" trigger={({ toggle, open, id }) =>
            <IconButton label={`${s.name}的操作`} icon={MoreHorizontal} size="sm" aria-expanded={open} aria-controls={id} onClick={toggle} />}
            items={[{ label: s.placeKind === 'mine' ? '改名' : '记为我的地点', icon: Pencil, onSelect: () => setNaming(s) }]} />}
        />)}</ListGroup>
      </Section>}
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

function StepsBlock({ day }: { day: Day }) {
  const steps = day.steps;
  const progress = Math.min(1, day.goalProgress ?? 0);
  const left = steps != null ? day.goalSteps - steps : null;
  return <div className="fp-steps">
    <p className="fp-steps-num"><span className="tabular">{steps != null ? steps.toLocaleString('en-US') : '—'}</span><small>步</small></p>
    <svg className="fp-goal" viewBox="0 0 100 4" preserveAspectRatio="none" role="img" aria-label={steps != null ? `完成目标的 ${Math.round(progress * 100)}%` : '暂无步数'}>
      <rect x="0" y="0" width="100" height="4" rx="2" className="fp-goal-track" />
      <rect x="0" y="0" width={progress * 100} height="4" rx="2" className="fp-goal-fill" />
    </svg>
    <p className="fp-goal-text">{steps == null ? '这一天没有步数记录' : left != null && left > 0 ? `目标 ${day.goalSteps.toLocaleString('en-US')} 步，还差 ${left.toLocaleString('en-US')}` : `达成 ${day.goalSteps.toLocaleString('en-US')} 步目标`}</p>
    <div className="fp-stats">
      <StatTile label="距离" value={day.distanceLabel ?? '—'} detail={day.distanceEstimated && day.distanceLabel ? '按步数估算' : undefined} />
      <StatTile label="爬楼" value={day.floors != null ? `${day.floors} 层` : '—'} />
      <StatTile label="活动" value={day.activeMinutes != null ? `${day.activeMinutes} 分钟` : '—'} />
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
