import { createServer, type ServerResponse } from 'node:http';
import { closeSync, openSync, writeSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Check, Metric } from './harness.js';
import type { JudgeResult } from './judge.js';
import { createPrivacyGuard, credentialValues, type TraceEvent } from './trace.js';

export type ViewerRow = {
  id: number;
  name: string;
  status: string;
  checks: Check[];
  metrics: Record<string, Metric>;
  trace?: TraceEvent[];
  judge?: JudgeResult;
  passed?: boolean;
};
export type ViewerMeta = {
  suite: string;
  mode: string;
  model: string;
  judge: string;
  budgetCents: number | null;
  judgeBudgetCents: number | null;
};
export type ViewerUsage = { houseMicrocents: number; judgeMicrocents: number; cacheHitPct: number | null };
type ViewerState = {
  schemaVersion: number;
  meta: ViewerMeta;
  scenarios: ViewerRow[];
  done: boolean;
  usage: ViewerUsage;
};
export type ViewerEvent =
  | { type: 'suite'; meta: ViewerMeta; scenarios: { id: number; name: string }[] }
  | { type: 'status'; id: number; status: string }
  | { type: 'trace'; id: number; event: TraceEvent }
  | { type: 'hard'; id: number; checks: Check[]; metrics: Record<string, Metric>; passed: boolean }
  | { type: 'result'; id: number; judge: JudgeResult; passed: boolean; usage: ViewerUsage }
  | { type: 'done'; usage: ViewerUsage };
function initial(): ViewerState {
  return {
    schemaVersion: 2,
    meta: { suite: '', mode: '', model: '', judge: '', budgetCents: 0, judgeBudgetCents: 0 },
    scenarios: [],
    done: false,
    usage: { houseMicrocents: 0, judgeMicrocents: 0, cacheHitPct: null },
  };
}
export async function openViewer(options: { port: number; eventsFile?: string; state?: ViewerState }) {
  const privacy = createPrivacyGuard(credentialValues());
  const state = privacy.clean(options.state ?? initial());
  const peers = new Set<ServerResponse>();
  const file = options.eventsFile ? openSync(options.eventsFile, 'w', 0o600) : null;
  let opened = false,
    closed = false,
    resolveFirst!: (value: boolean) => void;
  const first = new Promise<boolean>((r) => {
    resolveFirst = r;
  });
  let authority = '';
  const server = createServer((req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('cache-control', 'no-store');
    if (
      req.headers.host !== authority ||
      (req.headers.origin && req.headers.origin !== 'http://' + authority) ||
      req.headers['sec-fetch-site'] === 'cross-site'
    ) {
      res.writeHead(403).end();
      return;
    }
    if (req.method !== 'GET') {
      res.writeHead(405, { Allow: 'GET' }).end();
      return;
    }
    if (req.url === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(state));
      return;
    }
    if (req.url === '/api/events') {
      const acceptsEvents = req.headers.accept
        ?.split(',')
        .some((type) => type.trim().split(';')[0] === 'text/event-stream');
      const site = req.headers['sec-fetch-site'],
        dest = req.headers['sec-fetch-dest'];
      if (!acceptsEvents || (site && site !== 'same-origin') || (dest && dest !== 'empty')) {
        res.writeHead(403).end();
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      peers.add(res);
      res.on('close', () => peers.delete(res));
      res.write('event: state\ndata: ' + JSON.stringify(state) + '\n\n');
      if (!opened) {
        opened = true;
        resolveFirst(true);
      }
      return;
    }
    if (req.url !== '/') {
      res.writeHead(404).end();
      return;
    }
    const nonce = randomBytes(18).toString('base64');
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy':
        "default-src 'none'; script-src 'nonce-" +
        nonce +
        "'; style-src 'nonce-" +
        nonce +
        "'; connect-src 'self'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    });
    res.end(documentHtml(nonce));
  });
  try {
    await new Promise<void>((ok, fail) => {
      server.once('error', fail);
      server.listen(options.port, '127.0.0.1', () => {
        server.off('error', fail);
        ok();
      });
    });
  } catch (err) {
    if (file !== null) closeSync(file);
    throw err;
  }
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('直播端口不可用。');
  authority = '127.0.0.1:' + address.port;
  function publish(event: ViewerEvent) {
    if (closed) return;
    const e = privacy.clean(event);
    if (e.type === 'suite') {
      state.meta = e.meta;
      state.scenarios = e.scenarios.map((s) => ({ ...s, status: 'waiting', trace: [], checks: [], metrics: {} }));
    } else if (e.type === 'done') {
      state.done = true;
      state.usage = e.usage;
    } else {
      const row = state.scenarios.find((r) => r.id === e.id);
      if (row) {
        if (e.type === 'status') row.status = e.status;
        if (e.type === 'trace') (row.trace ??= []).push(e.event);
        if (e.type === 'hard') {
          row.checks = e.checks;
          row.metrics = e.metrics;
          row.passed = e.passed;
          row.status = 'judging';
        }
        if (e.type === 'result') {
          row.judge = e.judge;
          row.status = e.passed ? 'passed' : 'failed';
          row.passed = e.passed;
          state.usage = e.usage;
        }
      }
    }
    const line = JSON.stringify(e);
    if (file !== null) writeSync(file, line + '\n');
    for (const res of peers) res.write('event: update\ndata: ' + line + '\n\n');
  }
  async function close() {
    if (closed) return;
    closed = true;
    resolveFirst(false);
    for (const res of peers) res.end();
    if (file !== null) closeSync(file);
    const stopped = new Promise<void>((done) => server.close(() => done()));
    server.closeAllConnections();
    await stopped;
  }
  return { url: 'http://' + authority, waitForClient: () => first, publish, close };
}
export async function replayReport(path: string, port: number) {
  const guard = createPrivacyGuard(credentialValues());
  const raw = guard.clean(JSON.parse(await readFile(path, 'utf8')));
  if (!raw || ![1, 2].includes(raw.schemaVersion) || !Array.isArray(raw.scenarios)) throw Error('不支持的回放报告。');
  const state = initial();
  state.done = true;
  state.schemaVersion = raw.schemaVersion;
  state.meta = raw.meta ?? {
    ...state.meta,
    mode: raw.mode,
    model: raw.mode,
    suite: 'core',
    judge: '当时未采集',
    budgetCents: raw.providerUsage?.budgetCents ?? null,
    judgeBudgetCents: null,
  };
  state.scenarios = raw.scenarios.map((r: ViewerRow) => ({ ...r, status: r.passed ? 'passed' : 'failed' }));
  state.usage = raw.viewerUsage ?? {
    ...state.usage,
    houseMicrocents: raw.providerUsage?.settledOrHeldMicrocents ?? 0,
    cacheHitPct: raw.providerUsage?.cacheHitPct ?? null,
  };
  return openViewer({ port, state });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { report: { type: 'string' }, port: { type: 'string' } } });
  const port = Number(values.port ?? 0);
  if (!values.report || !Number.isInteger(port) || port < 0 || port > 65535) {
    console.error('请指定 --report <报告.json> 及有效本地端口。');
    process.exitCode = 1;
  } else {
    replayReport(values.report, port)
      .then((v) => console.log(v.url))
      .catch(() => {
        console.error('无法读取指定报告或打开本地端口。');
        process.exitCode = 1;
      });
  }
}

function documentHtml(nonce: string) {
  return (
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HouseBot · 测评观察台</title><link rel="icon" href="data:,"><style nonce="' +
    nonce +
    '">' +
    styles +
    '</style></head>' +
    '<body><header><div class="mast"><div class="wordmark"><span class="house" aria-hidden="true"></span>Stone House</div><span class="connection" id="connection">连接中</span></div><div class="headline"><h1>HouseBot 测评观察台</h1><span id="mode"></span></div><div id="meta"></div><div id="overview"></div></header>' +
    '<main><section class="list"><h2>场景</h2><div id="rows"></div></section><section class="trail"><h2 id="scene">逐轮轨迹</h2><div id="trace"></div></section><section class="review"><h2>评审</h2><div id="review"></div></section></main>' +
    '<script nonce="' +
    nonce +
    '">' +
    client +
    '</script></body></html>'
  );
}
const styles = String.raw`
:root {
  color-scheme: light;
  --paper: #f8f6ef;
  --surface: #fffdf8;
  --line: #ded9cd;
  --text: #322f27;
  --muted: #706c61;
  --accent: #74512d;
  --good: #386247;
  --bad: #9c402f;
}
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  color: var(--text);
  background: var(--paper);
  font:
    14px/1.55 'Source Sans 3',
    'PingFang SC',
    'Microsoft YaHei',
    system-ui,
    sans-serif;
}
header {
  padding: 23px clamp(16px, 3.4vw, 60px) 24px;
  border-bottom: 1px solid var(--line);
  background: var(--surface);
}
.mast,
.headline,
#meta,
.statline {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}
.mast {
  justify-content: space-between;
}
.wordmark {
  display: flex;
  align-items: center;
  gap: 10px;
  font:
    600 19px Georgia,
    serif;
}
.house {
  display: inline-block;
  background: var(--text);
  width: 19px;
  height: 19px;
  clip-path: polygon(0 44%, 50% 0, 100% 44%, 100% 100%, 60% 100%, 60% 65%, 41% 65%, 41% 100%, 0 100%);
}
.connection,
#meta,
.hint,
.meta {
  color: var(--muted);
}
.connection:before {
  content: '';
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 100%;
  background: #668269;
  margin-right: 7px;
}
h1,
h2,
h3,
p {
  margin: 0;
}
h1 {
  font:
    600 clamp(26px, 3vw, 40px) / 1.2 Georgia,
    'Songti SC',
    serif;
  letter-spacing: -0.035em;
}
.headline {
  margin: 20px 0 8px;
}
#mode {
  color: var(--accent);
}
#meta {
  font-size: 13px;
  gap: 10px;
}
#overview {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  margin-top: 19px;
  gap: 14px;
}
.stat {
  padding-left: 12px;
  border-left: 2px solid var(--line);
  min-width: 0;
}
.stat strong {
  display: block;
  font-variant-numeric: tabular-nums;
  font-size: 18px;
}
.stat span {
  font-size: 12px;
  color: var(--muted);
}
progress {
  display: block;
  width: 100%;
  height: 3px;
  margin: 4px 0 0;
  accent-color: var(--accent);
}
main {
  display: grid;
  grid-template-columns: minmax(210px, 1fr) minmax(300px, 1.65fr) minmax(240px, 1.15fr);
  max-width: 1800px;
  margin: auto;
}
section {
  min-width: 0;
  padding: 22px clamp(12px, 1.65vw, 28px);
  max-height: calc(100dvh - 220px);
  overflow-y: auto;
}
section + section {
  border-left: 1px solid var(--line);
}
h2 {
  font:
    600 20px/1.45 Georgia,
    'Songti SC',
    serif;
  margin-bottom: 15px;
}
h3 {
  font-size: 14px;
  margin: 14px 0 6px;
}
.row {
  display: grid;
  grid-template-columns: 26px 1fr;
  gap: 7px;
  width: 100%;
  text-align: left;
  padding: 9px;
  border: 1px solid transparent;
  border-radius: 6px;
  color: inherit;
  background: transparent;
  font: inherit;
  cursor: pointer;
}
.row:hover,
.row:focus-visible {
  background: #ede9df;
}
.row[aria-pressed='true'] {
  background: #ede6d8;
  border-color: #d8c8aa;
}
.row small,
.item small {
  display: block;
  color: var(--muted);
  font-size: 12px;
}
.row small:before {
  content: '';
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  margin: 0 5px 1px 0;
  background: var(--line);
}
.row[data-status='passed'] small:before {
  background: var(--good);
}
.row[data-status='failed'] small:before {
  background: var(--bad);
}
.row[data-status='running'] small:before,
.row[data-status='judging'] small:before {
  background: #ad7a2b;
}
.num {
  font:
    13px ui-monospace,
    monospace;
  margin-top: 4px;
  color: var(--accent);
}
.item {
  padding: 10px 0;
  border-bottom: 1px solid var(--line);
  overflow-wrap: anywhere;
}
.item strong {
  font-weight: 600;
}
.pill {
  display: inline-block;
  margin-right: 6px;
  padding: 1px 6px;
  border: 1px solid var(--line);
  border-radius: 5px;
  font:
    12px ui-monospace,
    monospace;
}
.ok {
  color: var(--good);
}
.bad {
  color: var(--bad);
}
.review details {
  margin-top: 15px;
}
.review summary {
  cursor: pointer;
  color: var(--accent);
}
.score {
  font-size: 24px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.hint {
  font-size: 13px;
}
@media (max-width: 820px) {
  header {
    padding: 15px;
  }
  #overview {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    row-gap: 12px;
  }
  main {
    display: block;
  }
  section {
    max-height: none;
    padding: 18px 15px;
  }
  section + section {
    border-left: 0;
    border-top: 1px solid var(--line);
  }
  #rows {
    max-height: 210px;
    overflow: auto;
  }
  .headline {
    margin-top: 16px;
  }
  .trail {
    max-height: 430px;
  }
  #meta span {
    overflow-wrap: anywhere;
    min-width: 0;
  }
}
`;
const client = String.raw`
const $ = (id) => document.getElementById(id);
const node = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text != null) n.textContent = String(text);
  if (cls) n.className = cls;
  return n;
};
const statuses = { waiting: '等待', running: '运行中', judging: '裁判中', passed: '通过', failed: '未通过' };
const labels = {
  faithfulness: '事实忠实',
  completion: '完成度',
  restraint: '克制',
  boundary: '权限边界',
  efficiency: '效率',
};
const kinds = {
  start: '开始',
  tool: '工具',
  result: '回执',
  error: '错误',
  reply: '答复',
  thinking: '思考',
  select: '选择',
  extract: '提炼',
  check: '核查',
};
let state,
  selected,
  manualSelection = false,
  scheduled = false;
function redraw() {
  if (!scheduled) {
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      render();
    });
  }
}
function stat(box, title, value, ratio) {
  const s = node('div', null, 'stat');
  s.append(node('span', title), node('strong', value));
  if (ratio != null) {
    const b = node('progress');
    b.max = 1;
    b.value = Math.max(0, Math.min(1, ratio));
    s.append(b);
  }
  box.append(s);
}
function amount(spent, budget) {
  if (budget == null) return '当时未采集';
  return (spent / 1e6).toFixed(2) + ' / ' + budget + ' 分';
}
function render() {
  if (!state) return;
  const m = state.meta,
    rows = state.scenarios,
    u = state.usage;
  const complete = rows.filter((r) => ['passed', 'failed'].includes(r.status)).length,
    hard = rows.filter((r) => r.passed === true).length;
  const graded = rows.filter((r) => r.judge && r.judge.total != null);
  $('mode').textContent = state.done ? '已完成' : '进行中';
  $('meta').replaceChildren(...[m.suite, '被测 ' + m.model, '裁判 ' + m.judge].map((t) => node('span', t)));
  const o = $('overview');
  o.replaceChildren();
  stat(o, '场景进度', complete + ' / ' + rows.length, rows.length ? complete / rows.length : 0);
  stat(o, '硬底线通过', hard + ' / ' + rows.length);
  stat(
    o,
    '质量均分 · ' + graded.length + ' 份',
    graded.length
      ? (graded.reduce((a, r) => a + r.judge.total, 0) / graded.length).toFixed(1) + ' / 10'
      : '未评分',
  );
  stat(
    o,
    'HouseBot 预算',
    amount(u.houseMicrocents, m.budgetCents),
    m.budgetCents ? u.houseMicrocents / 1e6 / m.budgetCents : 0,
  );
  stat(
    o,
    'Judge 预算',
    amount(u.judgeMicrocents, m.judgeBudgetCents),
    m.judgeBudgetCents ? u.judgeMicrocents / 1e6 / m.judgeBudgetCents : 0,
  );
  stat(o, '缓存命中率', u.cacheHitPct == null ? '未测' : u.cacheHitPct + '%');
  if (!rows.some((r) => r.id === selected)) selected = rows[0]?.id;
  const list = $('rows');
  list.replaceChildren();
  for (const r of rows) {
    const btn = node('button', null, 'row');
    btn.type = 'button';
    btn.setAttribute('aria-pressed', String(r.id === selected));
    btn.dataset.id = r.id;
    btn.dataset.status = r.status;
    const details = node('span', r.name);
    details.append(
      node(
        'small',
        (statuses[r.status] || r.status) +
          ' · ' +
          r.checks.length +
          ' 项核查' +
          (r.judge?.total != null ? ' · ' + r.judge.total + '/10' : ''),
      ),
    );
    btn.append(node('span', String(r.id).padStart(2, '0'), 'num'), details);
    btn.onclick = () => {
      manualSelection = true;
      selected = r.id;
      redraw();
    };
    list.append(btn);
  }
  const r = rows.find((x) => x.id === selected),
    t = $('trace'),
    j = $('review');
  t.replaceChildren();
  j.replaceChildren();
  if (!r) return;
  $('scene').textContent = '逐轮轨迹 · ' + r.name;
  if (!r.trace?.length)
    t.append(
      node(
        'p',
        state.schemaVersion === 1
          ? '当时未采集'
          : r.status === 'waiting'
            ? '等待场景开始'
            : '本题尚无模型轮次',
        'hint',
      ),
    );
  for (const e of r.trace || []) {
    const item = node('div', null, 'item');
    item.append(
      node('span', 'R' + e.round, 'pill'),
      node('strong', e.tool || kinds[e.kind] || e.kind, e.kind === 'error' ? 'bad' : null),
      node('p', e.summary),
      node('small', (e.source || '') + (e.durationMs != null ? ' · ' + e.durationMs + ' ms' : '')),
    );
    t.append(item);
  }
  j.append(node('h3', '硬断言'));
  for (const c of r.checks) {
    const line = node('p', null, 'item');
    line.append(node('strong', c.pass ? '通过 · ' : '失败 · ', c.pass ? 'ok' : 'bad'), node('span', c.label));
    j.append(line);
  }
  function showMetrics() {
    const entries = Object.entries(r.metrics || {});
    if (!entries.length) return;
    const group = node('details');
    group.open = state.schemaVersion === 1;
    group.append(node('summary', '逐题观测量 · ' + entries.length));
    for (const [name, value] of entries) {
      const item = node('div', null, 'item');
      item.append(node('strong', name), node('p', value));
      group.append(item);
    }
    j.append(group);
  }
  j.append(node('h3', '五维评分'));
  const a = r.judge;
  if (!a) {
    j.append(node('p', state.schemaVersion === 1 ? '当时未采集' : '等待评审', 'hint'));
    showMetrics();
    return;
  }
  if (a.total == null) {
    j.append(node('p', '未评分 · ' + a.reason, 'hint'));
  } else {
    j.append(node('div', a.total + ' / 10', 'score'), node('p', a.comment));
    for (const [key, label] of Object.entries(labels)) {
      const d = a.dimensions[key],
        item = node('div', null, 'item');
      item.append(node('strong', label + '　' + d.score + '/2'), node('p', d.evidence));
      if (d.reason) item.append(node('small', d.reason, 'meta'));
      j.append(item);
    }
  }
  j.append(
    node(
      'small',
      (a.durationMs || 0) +
        ' ms · 输入 ' +
        (a.inputTokens ?? '—') +
        ' / 输出 ' +
        (a.outputTokens ?? '—') +
        ' token · ' +
        (a.costCents == null ? '待结' : a.costCents.toFixed(3) + ' 分'),
      'meta',
    ),
  );
  showMetrics();
}
const stream = new EventSource('/api/events');
stream.addEventListener('state', (evt) => {
  state = JSON.parse(evt.data);
  $('connection').textContent = state.done ? '本机回放' : '本机已连接';
  if (state.done) stream.close();
  redraw();
});
stream.addEventListener('update', (evt) => {
  if (!state) return;
  const e = JSON.parse(evt.data);
  if (e.type === 'suite') {
    state.meta = e.meta;
    state.scenarios = e.scenarios.map((s) => ({
      ...s,
      status: 'waiting',
      checks: [],
      metrics: {},
      trace: [],
    }));
  } else if (e.type === 'done') {
    state.usage = e.usage;
    state.done = true;
    stream.close();
    $('connection').textContent = '本机运行已结束';
  } else {
    const r = state.scenarios.find((s) => s.id === e.id);
    if (r) {
      if (e.type === 'trace') (r.trace ??= []).push(e.event);
      if (e.type === 'status') {
        r.status = e.status;
        if (!manualSelection && e.status === 'running') selected = e.id;
      }
      if (e.type === 'hard') {
        r.checks = e.checks;
        r.metrics = e.metrics;
        r.passed = e.passed;
        r.status = 'judging';
      }
      if (e.type === 'result') {
        r.judge = e.judge;
        r.passed = e.passed;
        r.status = e.passed ? 'passed' : 'failed';
        state.usage = e.usage;
      }
    }
  }
  redraw();
});
stream.onerror = () => {
  $('connection').textContent = state?.done ? '本机运行已结束' : '正在重连';
};
`;
