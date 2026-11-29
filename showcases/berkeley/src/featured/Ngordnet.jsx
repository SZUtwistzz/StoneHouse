import React, { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ArrowSquareOut, Graph } from "@phosphor-icons/react";
import { githubLink } from "../catalog.js";
import { queryHistory } from "./ngordnet-engine.js";
import FrequencyChart, { cursorFor } from "./ngordnet-chart.jsx";
import WordNetGraph from "./ngordnet-graph.jsx";
import { openingHistory, openingWords } from "./ngordnet-opening.jsx";
import QueryTrace from "./ngordnet-trace.jsx";
import "./ngordnet.css";

const opening = { words: openingWords, start: 1950, end: 2000, mode: "chart", series: openingHistory };
const textDraft = ({ words, start, end }) => ({ words: words.join(", "), start: String(start), end: String(end) });
const isNarrow = () => window.matchMedia("(max-width: 720px)").matches;

export function readQuery(draft) {
  const words = [...new Set(draft.words.split(/[,，]/u).map((word) => word.trim()).filter(Boolean))];
  if (!words.length) return { field: "words", error: "请输入单词，多个词用逗号分隔。" };
  for (const field of ["start", "end"]) {
    const raw = draft[field].trim();
    if (!/^\d{4}$/.test(raw) || Number(raw) < 1400 || Number(raw) > 2100)
      return { field, error: (field === "start" ? "起始" : "结束") + "年份须为 1400 至 2100 的整数。" };
  }
  const start = Number(draft.start), end = Number(draft.end);
  if (start > end) return { field: "end", error: "结束年份须等于或晚于起始年份。" };
  return { words, start, end };
}

function Attribution({ course }) {
  const template = "proj2a/static/";
  return (
    <details className="ng-credit">
      <summary>课程原界面与数据来源</summary>
      <p>查询区沿用 CS61B 的表单、红色按钮和图文切换。课程原版的 HistoryHandler 生成 PNG 图像。作品集用 Java 返回的年值绘制 SVG，原始文本由 HistoryTextHandler 输出。</p>
      <div>
        {[
          ["原版 HTML", "ngordnet_2a.html", 14, 45],
          ["原版 CSS", "ngordnet.css", 13, 59],
          ["原版交互", "ngordnet.js", 12, 76],
        ].map(([label, path, start, end]) => (
          <a key={path} href={githubLink(course, template + path, start, end)} target="_blank" rel="noreferrer">
            {label} <ArrowSquareOut size={12} />
          </a>
        ))}
        <a href={githubLink(course, "proj2a/src/main/HistoryHandler.java", 51, 59)} target="_blank" rel="noreferrer">
          课程 PNG 绘图 <ArrowSquareOut size={12} />
        </a>
        <a href="/projects/course-assets/ngordnet/NOTICE.txt" target="_blank" rel="noreferrer">
          数据与授权 <ArrowSquareOut size={12} />
        </a>
      </div>
      <p>词频来自课程的 Google Books 英文语料，观测年份为 1470–2019。词义来自 WordNet。作品集增加了每百万词游标、逐层词义图和源码演示。首图预载同一份 Java 查询的输出。</p>
    </details>
  );
}

function GraphHeading({ open, titleRef, toggle }) {
  return (
    <header className="ng-graph-head">
      <div className="ng-graph-intro">
        <Graph size={25} aria-hidden="true" />
        <div>
          <h2 ref={titleRef} tabIndex={-1}>词义图</h2>
          <p>{open ? "点词义展开一层，点 + 加入词频图。" : "沿 WordNet 找到下位词，再比较它们的词频。"}</p>
        </div>
      </div>
      <button type="button" className="ng-graph-toggle" aria-controls="ng-graph-panel" aria-expanded={open} onClick={toggle}>
        {open ? <><ArrowLeft size={15} /> 返回词频图</> : <>打开词义图 <ArrowRight size={15} /></>}
      </button>
    </header>
  );
}

export default function Ngordnet({ course, courseKey, initialGraph = false }) {
  const [result, setResult] = useState(opening);
  const [draft, setDraft] = useState(() => textDraft(opening));
  const [year, setYear] = useState(1977), [added, setAdded] = useState(null);
  const [pointViewed, setPointViewed] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(null);
  const [graphOpen, setGraphOpen] = useState(initialGraph), [visited, setVisited] = useState(initialGraph);
  const [graphWord, setGraphWord] = useState(openingWords[0]);
  const [graphContext, setGraphContext] = useState(null), [position, setPosition] = useState(null);
  const native = useRef(null), graphHeading = useRef(null), chartRef = useRef(null);
  const callId = useRef(0), composing = useRef(false), busyNow = useRef(false), retry = useRef(null);
  useEffect(() => {
    const id = ++callId.current;
    queryHistory(openingWords, opening.start, opening.end)
      .then((series) => { if (id === callId.current) setResult({ ...opening, series }); })
      .catch(() => {
        if (id !== callId.current) return;
        retry.current = { query: opening, mode: "chart" };
        setError({ error: "已显示预载词频图。Java 查询暂时无法载入。" });
      });
    return () => { callId.current++; };
  }, []);
  const followGraph = useCallback((context) => { setGraphContext(context); setPosition(null); }, []);
  function followYear(next) {
    setYear(next);
    setPointViewed(true);
    if (graphContext) { setGraphContext(null); setPosition(null); }
  }
  function revealChart() {
    setGraphOpen(false);
    setGraphContext(null);
    setPosition(null);
    setPointViewed(false);
    setResult((current) => current.mode === "chart" ? current : { ...current, mode: "chart" });
    requestAnimationFrame(() => {
      const target = chartRef.current || native.current;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "start" });
    });
  }
  function openGraph() {
    setVisited(true);
    setGraphOpen(true);
    setPosition(null);
    requestAnimationFrame(() => {
      graphHeading.current?.focus({ preventScroll: true });
      graphHeading.current?.scrollIntoView({ block: "nearest" });
    });
  }
  async function run(query, mode, newWord) {
    if (busyNow.current) return;
    const id = ++callId.current;
    busyNow.current = true;
    setBusy(true);
    setError(null);
    retry.current = { query, mode, newWord };
    try {
      const series = await queryHistory(query.words, query.start, query.end);
      if (id !== callId.current) return;
      setResult({ ...query, mode, series });
      setYear((previous) => cursorFor(series, previous ?? query.start, newWord));
      setAdded(newWord || null);
      setPointViewed(false);
      setPosition(null);
      setGraphContext(null);
      if (!newWord) setGraphWord(query.words[0]);
      retry.current = null;
    } catch {
      if (id === callId.current) setError({ error: "这次 Java 查询未能完成。可以重试。" });
    } finally {
      if (id === callId.current) { busyNow.current = false; setBusy(false); }
    }
  }
  function submit(event) {
    event.preventDefault();
    if (composing.current) return;
    const query = readQuery(draft);
    if (query.error) {
      setError(query);
      event.currentTarget.elements.namedItem(query.field)?.focus();
      return;
    }
    void run(query, event.nativeEvent.submitter?.value === "text" ? "text" : "chart");
  }
  function add(term) {
    if (busyNow.current || result.words.includes(term)) return;
    const query = { words: [...result.words, term], start: result.start, end: result.end };
    setDraft(textDraft(query));
    if (isNarrow()) revealChart();
    void run(query, "chart", term);
  }
  function update(field, value) {
    setDraft((previous) => ({ ...previous, [field]: value }));
    if (error?.field === field) setError(null);
  }
  function again() {
    const request = retry.current;
    if (request) void run(request.query, request.mode, request.newWord);
  }
  const graphArea = (
    <section className="ng-graph-area" aria-label="词义关系" id="ng-graph-panel" hidden={!graphOpen}>
      {graphOpen && <GraphHeading open titleRef={graphHeading} toggle={revealChart} />}
      {visited && (
        <WordNetGraph key={graphWord} initialWord={graphWord} visible={graphOpen} chartWords={result.words}
          pending={busy} add={add} onContext={followGraph} />
      )}
    </section>
  );
  const queryArea = (
      <section className="ng-native" aria-label="NGordnet 课程查询界面" ref={native} tabIndex={-1}>
        {result.mode === "text"
          ? <div className="ng-text-frame">
              <label htmlFor="textresult">History (text) <span>Java 原始相对频率</span></label>
              <textarea className="textresult ng-resize-none" id="textresult" readOnly
                value={result.series.map((row) => row.text).join("\n") + "\n"} spellCheck={false} />
              {result.series.some((row) => !row.points.length) && (
                <ul className="ng-text-missing" aria-label="空结果说明">
                  {result.series.filter((row) => !row.points.length).map((row) => (
                    <li key={row.word}><b>{row.word}</b> · {row.known ? "区间无记录" : "语料未收录"}</li>
                  ))}
                </ul>
              )}
            </div>
          : <FrequencyChart result={result} year={year} setYear={followYear} added={added} chartRef={chartRef} />}
        <form className="ng-native-form" noValidate onSubmit={submit}>
          <div className="ng-native-fields">
            {["words", "start", "end"].map((field) => (
              <label key={field} htmlFor={field}>
                {field}
                <input type="text" id={field} name={field} value={draft[field]}
                  inputMode={field === "words" ? "text" : "numeric"} autoCapitalize="none" autoComplete="off"
                  spellCheck={false} onChange={(event) => update(field, event.target.value)}
                  onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
                  onKeyDown={(event) => { if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault(); }}
                  aria-invalid={error?.field === field || undefined}
                  aria-describedby={error?.field === field ? "ng-query-error" : field === "words" ? "ng-word-help" : undefined} />
              </label>
            ))}
          </div>
          <div className="ng-native-actions">
            <button type="submit" id="history" className="btn" value="chart" disabled={busy}>History</button>
            <button type="submit" id="historytext" className="btn" value="text" disabled={busy}>History (text)</button>
          </div>
        </form>
        {error && <p id="ng-query-error" className="ng-query-error" role="alert">
          {error.error} {!error.field && <button type="button" onClick={again}>重试</button>}
        </p>}
        <div className="ng-native-foot">
          <span id="ng-word-help">多个词用逗号分隔</span>
          <Attribution course={course} />
        </div>
      </section>
  );
  return (
    <div className={"ngordnet" + (graphOpen ? " ng-graph-is-open" : "")}>
      {initialGraph && graphArea}
      {queryArea}
      {!initialGraph && graphArea}
      {!graphOpen && (
        <section className="ng-graph-area" aria-label="探索词义">
          <GraphHeading open={false} toggle={openGraph} />
        </section>
      )}
      <p className="ng-live" role="status" aria-live="polite" aria-atomic="true">
        {busy ? "正在查询词频…" : added ? "已加入 " + added + "，查询范围 " + result.start + " 至 " + result.end + "。" : ""}
      </p>
      <QueryTrace course={course} courseKey={courseKey} result={result} year={year} added={added}
        pointViewed={pointViewed} graphContext={graphContext} position={position} setPosition={setPosition} />
    </div>
  );
}
