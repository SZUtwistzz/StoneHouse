import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArrowLeft, Download, EyeOff, MapPin, Pencil, Plane, Plus, Sparkles, TrainFront } from 'lucide-react';
import { useResource, write, type Get } from './api';
import { ErrorText, Field, Result, useCreate, useSubmit } from './LifeUI';
import { Badge, Button, DatePicker, EmptyState, ListGroup, ListRow, Presence, Section, Sheet, Spinner } from '../components/ui';
import { AtlasGlobe } from '../components/footprints/AtlasGlobe';
import { TripMap } from '../components/footprints/FootprintMapHost';
import { StepHeatmap } from '../components/footprints/StepHeatmap';
import { dayColor } from '../components/footprints/draw';
import { CARD_H, CARD_W, drawRecap } from '../components/footprints/recapCard';
import { useServerNow } from './clock';

type Atlas = Get<'/v1/life/footprints/atlas'>;
type TripSummary = Atlas['trips'][number];
type TripDetail = Get<'/v1/life/footprints/trips/{id}'>;
type Recap = Get<'/v1/life/footprints/recap'>;

const ATLAS = '/v1/life/footprints/atlas';
const MODE_ICON = { flight: Plane, train: TrainFront, hotel: MapPin } as const;

/** 一生: where you've been, as a globe, a list of trips and a few honest numbers. */
export function AtlasSection() {
  const atlas = useResource<Atlas>(ATLAS);
  const [params, setParams] = useSearchParams();
  const tripId = params.get('trip');
  const [dove, setDove] = useState(false);
  const [adding, setAdding] = useState(false);
  const [recap, setRecap] = useState(false);
  const stage = useRef<HTMLDivElement | null>(null);
  // Once a trip is open (also from a shared link) the map is what you look at.
  useEffect(() => { if (dove) stage.current?.scrollIntoView({ block: 'start' }); }, [dove]);
  const openTrip = (id: string | null) => {
    if (id) stage.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    const next = new URLSearchParams(params);
    if (id) next.set('trip', id); else next.delete('trip');
    setDove(false);
    setParams(next, { replace: !id });
  };

  return <section className="fp-atlas" aria-labelledby="fp-atlas-title">
    <div className="fp-atlas-head">
      <div>
        <h2 className="fp-atlas-title" id="fp-atlas-title">去过的地方</h2>
        {atlas.data && <p className="fp-atlas-sub">从{atlas.data.home.name}出发，{atlas.data.totals.cities} 座城市、{atlas.data.totals.provinces} 个省份、{atlas.data.totals.countries} 个国家和地区</p>}
      </div>
      <div className="fp-atlas-actions">
        <Button size="sm" variant="ghost" icon={Plus} onClick={() => setAdding(true)}>补录旅程</Button>
        <Button size="sm" icon={Sparkles} onClick={() => setRecap(true)}>年度回顾</Button>
      </div>
    </div>
    <div ref={stage} className="fp-atlas-anchor" />
    <Result resource={atlas}>{a => <AtlasBody atlas={a} tripId={tripId} dove={dove} onDove={() => setDove(true)} onOpenTrip={openTrip} />}</Result>
    <Presence>
      {adding && <AddTripSheet key="add" onClose={() => setAdding(false)} />}
      {recap && <RecapSheet key="recap" year={atlas.data?.totals.year ?? null} onClose={() => setRecap(false)} />}
    </Presence>
  </section>;
}

function AtlasBody({ atlas, tripId, dove, onDove, onOpenTrip }: { atlas: Atlas; tripId: string | null; dove: boolean; onDove: () => void; onOpenTrip: (id: string | null) => void }) {
  const trip = atlas.trips.find(t => t.id === tripId) ?? null;
  const cities = useMemo(() => atlas.cities.map(c => ({ id: c.id, name: c.name, center: c.center, days: c.days, isHome: c.isHome })), [atlas.cities]);
  const arcs = useMemo(() => atlas.arcs, [atlas.arcs]);
  // First-visit moments are taken once per page load; acknowledging must not refetch mid-animation.
  const [moments] = useState(() => atlas.celebrations);
  const acked = useRef(false);
  const ack = (keys: string[]) => {
    if (acked.current || !keys.length) return;
    acked.current = true;
    void write('POST', '/v1/life/footprints/celebrations/ack', { keys }, { refresh: false }).catch(() => { acked.current = false; });
  };
  const pickCity = (id: string) => {
    const t = atlas.trips.find(x => x.cityId === id && !x.upcoming);
    if (t) onOpenTrip(t.id);
  };

  return <>
    <div className={'fp-atlas-stage' + (trip && dove ? ' is-trip' : '')}>
      <AtlasGlobe cities={cities} arcs={arcs} moments={moments} diveTo={trip ? trip.center : null}
        onPickTrip={onOpenTrip} onPickCity={pickCity} onMomentsDone={ack} onDove={onDove} />
      {trip && dove && <TripStage trip={trip} onBack={() => onOpenTrip(null)} />}
    </div>

    <div className="fp-atlas-grid">
      <Section title="旅程" className="fp-trips">
        {atlas.trips.length
          ? <ListGroup label="旅程">{atlas.trips.map(t => {
              const Icon = MODE_ICON[t.legs.find(l => l.mode !== 'hotel')?.mode ?? 'hotel'];
              return <ListRow key={t.id} leading={<Icon size={16} aria-hidden="true" />} title={t.title}
                subtitle={`${t.rangeLabel} · ${t.regionLabel}`}
                meta={t.upcoming ? <Badge tone="info">即将出发</Badge> : t.nights ? `${t.nights} 晚` : '一天'}
                selected={t.id === tripId} onClick={() => onOpenTrip(t.id)} label={`${t.title}，${t.rangeLabel}`} />;
            })}</ListGroup>
          : <EmptyState title="还没有旅程" description="离开常住城市过夜、或者订票邮件到达后，旅程会出现在这里。" />}
      </Section>

      <Section title="点亮" className="fp-lit">
        <p className="fp-lit-count"><span className="tabular">{atlas.totals.provinces}</span> / {atlas.totals.provincesTotal} 个省份</p>
        <ul className="fp-provinces" aria-label="省份">{atlas.provinces.map(p =>
          <li key={p.code} className={p.lit ? 'is-lit' : ''} title={p.lit && p.firstDate ? `${p.name} · ${p.firstDate.slice(0, 4)} 年首次到达` : p.name}>
            <span>{p.name}</span>{p.lit && <span className="sr-only">已点亮</span>}
          </li>)}</ul>
        <p className="fp-countries">{atlas.countries.map(c => <span key={c.code}>{c.name}<small>{c.firstDate.slice(0, 4)}</small></span>)}</p>
      </Section>

      <Section title="一年的步数" className="fp-year">
        <StepHeatmap days={atlas.heatmap.days} goal={atlas.heatmap.goalSteps} today={atlas.heatmap.to} />
        <ul className="fp-conversions">{atlas.conversions.map(c => <li key={c.key}><strong>{c.label}</strong><span>{c.detail}</span></li>)}</ul>
      </Section>

      <Section title="里程碑" className="fp-milestones">
        <ul className="fp-ms">{atlas.milestones.map(m => <li key={m.key} className={m.achieved ? 'is-done' : ''}>
          <div className="fp-ms-text"><strong>{m.label}</strong><span>{m.detail}</span></div>
          {m.achieved ? <span className="fp-ms-date">{m.achievedLabel}</span>
            : <svg className="fp-ms-bar" viewBox="0 0 100 4" preserveAspectRatio="none" role="img" aria-label={`完成 ${Math.round(m.progress * 100)}%`}>
                <rect width="100" height="4" rx="2" className="fp-goal-track" /><rect width={m.progress * 100} height="4" rx="2" className="fp-goal-fill" />
              </svg>}
        </li>)}</ul>
      </Section>

      <Section title="常去的地方" className="fp-places">
        {atlas.topPlaces.length
          ? <ul className="fp-top">{atlas.topPlaces.map(p => <li key={p.name}>
              <span className="fp-top-name">{p.name}</span>
              <svg className="fp-top-bar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect width={(p.minutes / atlas.topPlaces[0]!.minutes) * 100} height="6" rx="3" /></svg>
              <span className="fp-top-time">{p.minutesLabel}</span>
            </li>)}</ul>
          : <p className="fp-quiet">最近三个月还没有停留记录。</p>}
        <p className="fp-quiet">最近三个月</p>
      </Section>
    </div>
  </>;
}

function TripStage({ trip, onBack }: { trip: TripSummary; onBack: () => void }) {
  const detail = useResource<TripDetail>(`/v1/life/footprints/trips/${encodeURIComponent(trip.id)}`);
  const [focus, setFocus] = useState<number | null>(null);
  const d = detail.data;
  return <>
    <div className="fp-trip-stage">
      {d && d.days.some(x => x.segments.length)
        ? <TripMap days={d.days} bbox={d.bbox} focus={focus} label={`${d.title}的路线，共 ${d.days.length} 天`} />
        : <div className="fp-map fp-map--trip fp-map--empty">{d ? <EmptyState icon={MapPin} title="这段旅程没有位置记录" description="补录或只有订票信息的旅程只显示在地球上。" /> : <Spinner size="lg" label="正在读取…" />}</div>}
      <Button size="sm" icon={ArrowLeft} className="fp-trip-back" onClick={onBack}>回到地球</Button>
    </div>
    <Sheet title={trip.title} onClose={onBack} placement="side">
      <Result resource={detail}>{v => <TripPanel trip={v} onFocus={setFocus} focus={focus} onClose={onBack} />}</Result>
    </Sheet>
  </>;
}

function TripPanel({ trip, focus, onFocus, onClose }: { trip: TripDetail; focus: number | null; onFocus: (i: number | null) => void; onClose: () => void }) {
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(trip.title);
  const submit = useSubmit();
  const patch = (body: { title?: string; hidden?: boolean }, after?: () => void) => void submit.run(async () => {
    await write('PATCH', `/v1/life/footprints/trips/${encodeURIComponent(trip.id)}`, body, { version: trip.version });
    after?.();
  });
  return <div className="fp-trip">
    <p className="fp-trip-range">{trip.rangeLabel} · {trip.regionLabel}</p>
    <div className="fp-trip-facts">
      <span><strong className="tabular">{trip.days.length}</strong> 天</span>
      {trip.totalStepsLabel && <span><strong className="tabular">{trip.totalStepsLabel.replace(' 步', '')}</strong> 步</span>}
      <span className="fp-quiet">{trip.originLabel}</span>
    </div>
    {trip.legs.length > 0 && <ListGroup label="行程">{trip.legs.map(l => {
      const Icon = MODE_ICON[l.mode];
      return <ListRow key={l.id} leading={<Icon size={16} aria-hidden="true" />}
        title={l.mode === 'hotel' ? l.toLabel : `${l.code} ${l.fromLabel} → ${l.toLabel}`}
        subtitle={l.arriveLabel ? `${l.departLabel} – ${l.arriveLabel}` : l.departLabel} meta={l.modeLabel} />;
    })}</ListGroup>}
    <ListGroup label="每一天">{trip.days.map(d => <ListRow key={d.date}
      leading={<svg className="fp-dot" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="5" fill={dayColor(d.dayIndex)} /></svg>}
      title={`第 ${d.dayIndex + 1} 天 · ${d.dateLabel}`}
      subtitle={d.highlights.length ? d.highlights.join('、') : undefined}
      meta={d.steps != null ? `${d.steps.toLocaleString('en-US')} 步` : undefined}
      selected={focus === d.dayIndex}
      onClick={() => onFocus(focus === d.dayIndex ? null : d.dayIndex)} />)}</ListGroup>
    <div className="fp-trip-actions">
      {renaming
        ? <form className="fp-inline" onSubmit={(e: FormEvent) => { e.preventDefault(); patch({ title: title.trim() }, () => setRenaming(false)); }}>
            <input className="input" aria-label="旅程名称" maxLength={60} value={title} onChange={e => setTitle(e.target.value)} data-autofocus />
            <Button type="submit" variant="primary" size="sm" busy={submit.busy} disabled={!title.trim()}>保存</Button>
          </form>
        : <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setRenaming(true)}>改名</Button>}
      <Button size="sm" variant="ghost" icon={EyeOff} onClick={() => patch({ hidden: true }, onClose)}>隐藏这段旅程</Button>
    </div>
    <ErrorText text={submit.error} />
  </div>;
}

function AddTripSheet({ onClose }: { onClose: () => void }) {
  const today = useServerNow()?.slice(0, 10);
  const [q, setQ] = useState('');
  const [city, setCity] = useState<{ id: string; name: string; regionLabel: string } | null>(null);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const search = useResource<Get<'/v1/life/places/search'>>(q.trim() && !city ? `/v1/life/places/search?q=${encodeURIComponent(q.trim())}` : null);
  const submit = useSubmit();
  const create = useCreate();
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!city || !start) return;
    void submit.run(async () => {
      await create('/v1/life/footprints/trips', { cityId: city.id, startDate: start, endDate: end || start });
      onClose();
    });
  };
  return <Sheet title="补录旅程" onClose={onClose} footer={<>
    <Button onClick={onClose}>取消</Button>
    <Button variant="primary" type="submit" form="fp-trip-form" busy={submit.busy} disabled={!city || !start}>添加旅程</Button>
  </>}>
    <form id="fp-trip-form" className="fp-form" onSubmit={save}>
      <Field title="城市">
        {city
          ? <span className="fp-picked"><strong>{city.name}</strong><span className="fp-quiet">{city.regionLabel}</span><Button size="sm" variant="ghost" onClick={() => { setCity(null); setQ(''); }}>换一个</Button></span>
          : <input className="input" value={q} onChange={e => setQ(e.target.value)} placeholder="例如成都" data-autofocus />}
      </Field>
      {!city && !!search.data?.items.length && <ListGroup label="城市">{search.data.items.map(c =>
        <ListRow key={c.id} title={c.name} meta={c.regionLabel} onClick={() => setCity(c)} />)}</ListGroup>}
      {!city && q.trim() && search.data && !search.data.items.length && <p className="fp-quiet">没有找到这座城市。</p>}
      <Field title="出发"><DatePicker value={start} today={today} max={today} placeholder="选择日期" onChange={setStart} /></Field>
      <Field title="回来（当天往返可不填）"><DatePicker value={end} today={today} max={today} placeholder="同一天" onChange={setEnd} /></Field>
      <ErrorText text={submit.error} />
    </form>
  </Sheet>;
}

function RecapSheet({ year, onClose }: { year: number | null; onClose: () => void }) {
  const recap = useResource<Recap>(year ? `/v1/life/footprints/recap?year=${year}` : null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const canDraw = typeof CanvasRenderingContext2D !== 'undefined';
  useEffect(() => {
    const el = canvas.current;
    if (!recap.data || !el || !canDraw) return;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    drawRecap(ctx, recap.data);
    let made: string | null = null;
    el.toBlob(b => { if (b) { made = URL.createObjectURL(b); setUrl(made); } }, 'image/png');
    return () => { if (made) URL.revokeObjectURL(made); };
  }, [recap.data, canDraw]);
  return <Sheet title={year ? `${year} 年度回顾` : '年度回顾'} onClose={onClose} size="lg" footer={<>
    <Button onClick={onClose}>关闭</Button>
    {url && <a className="btn btn-primary" href={url} download={`足迹-${year}.png`}><Download size={16} aria-hidden="true" />保存图片</a>}
  </>}>
    <Result resource={recap}>{r => <div className="fp-recap">
      {canDraw && <canvas ref={canvas} width={CARD_W} height={CARD_H} className="fp-recap-card" role="img"
        aria-label={`${r.year} 年走了 ${r.stepsLabel}，${r.distanceLabel}，去了 ${r.cities.length} 座城市`} />}
      <ul className="fp-recap-facts">
        <li>走了 {r.stepsLabel}，{r.distanceLabel}</li>
        <li>去了 {r.cities.length} 座城市{r.newCities ? `，其中 ${r.newCities} 座是第一次` : ''}</li>
        {r.trips.map(t => <li key={t.title + t.rangeLabel}>{t.title} · {t.rangeLabel}</li>)}
      </ul>
      <p className="fp-quiet">图片只包含城市，不含路线和家的位置。</p>
    </div>}</Result>
  </Sheet>;
}
