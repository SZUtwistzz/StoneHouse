import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowClockwise, ArrowsOut, ArrowsIn, CaretRight, Flag, Leaf, MinusCircle, Shield, SkipForward } from "@phosphor-icons/react";
import SourceView from "../SourceView.jsx";
import { githubLink } from "../catalog.js";
import { createAntsEngine, openingAntsState } from "./ants-engine.js";
import "./ants.css";

const art = "/projects/course-assets/ants-art/";
const names = {
  Bodyguard: "保镖蚁", Thrower: "投掷蚁", Harvester: "采集蚁", Short: "短程投掷蚁",
  Long: "长程投掷蚁", Fire: "火蚁", Wall: "墙蚁", Hungry: "饥饿蚁", Ninja: "忍者蚁",
  Scuba: "潜水投掷蚁", Queen: "蚁后", Laser: "激光蚁", Tank: "坦克蚁",
  Bee: "蜜蜂", Wasp: "黄蜂", Boss: "蜂王",
};
const firstAnts = ["Bodyguard", "Thrower", "Harvester", "Short", "Wall"];
const laneNames = ["上路", "中路", "下路"];
const stage = { deploy: "布阵中", acting: "行动中", over: "已结束" };
const phases = ["布阵", "蚂蚁行动", "蜜蜂行动", "蜂巢出兵"];
const phaseFor = { opening: 0, deploy: 0, remove: 0, turn: 0, ants: 1, bees: 2, wave: 3 };
const initialCell = [1, 2];
const sourceQuestion = { status: "ready", path: "project/ants/ants.py", start: 733, end: 735 };

function occupants(cell) {
  return [cell.ant, cell.contained, ...cell.bees].filter(Boolean).map((bug) => names[bug.type] + " " + bug.health + " 生命").join("，");
}

function Sprite({ type, slot }) {
  return <img className={"ants-sprite " + slot} src={art + type + ".webp"} alt="" draggable="false" />;
}

function Board({ state, selected, overview, onCell, boardRef, frameNumber }) {
  const cols = state.board[0].length;
  const opener = state.mode === "opening" && state.trace.kind === "opening";
  return (
    <div className={"ants-scroll" + (overview ? " ants-overview" : "")} ref={boardRef}
      role="region" aria-label="蚁巢棋盘">
      <div className="ants-map" style={{ "--ant-columns": cols }}>
        <div className="ants-grid">
          {state.board.flat().map((cell) => {
            const { lane, col, ant, contained, bees } = cell;
            const selectedHere = selected[0] === lane && selected[1] === col;
            const focused = state.trace.focus.some((pos) => pos.lane === lane && pos.col === col);
            const ghost = opener && lane === 1 && col === 2;
            return (
              <button key={lane + "-" + col} type="button" data-lane={lane} data-col={col}
                className={"ants-tile" + (selectedHere ? " chosen" : "") + (focused ? " trace-target" : "") + (cell.water ? " wet" : "")}
                aria-pressed={selectedHere}
                aria-label={laneNames[lane] + "第 " + (col + 1) + " 格，" + (cell.water ? "水域，" : "") + (occupants(cell) || "空格")}
                onClick={() => onCell(lane, col)}>
                {cell.water && <span className="ants-water" aria-hidden="true">≈</span>}
                <span className={"ants-actors" + (focused ? " act-" + state.trace.kind : "")} key={focused ? frameNumber : "still"}>
                  {ant && <Sprite type={ant.type} slot={contained ? "guard" : (bees.length ? "ant sharing" : "ant")} />}
                  {contained && <Sprite type={contained.type} slot="inside" />}
                  {ghost && <Sprite type="Bodyguard" slot="guard ghost" />}
                  {bees.length > 0 && <Sprite type={bees[0].type} slot={ant ? "bee sharing" : "bee"} />}
                </span>
                {bees.length > 1 && <span className="ants-bee-count">×{bees.length}</span>}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function AntPicker({ catalog, food, choice, onChoose, remove, onRemove }) {
  const [more, setMore] = useState(false);
  const common = firstAnts.map((type) => catalog.find((ant) => ant.type === type));
  const ants = more ? [...common, ...catalog.filter((ant) => !firstAnts.includes(ant.type))] : common;
  return (
    <div className="ants-picker">
      <div className="ants-picker-head">
        <h3>选择蚂蚁</h3>
        <button type="button" aria-expanded={more} onClick={() => setMore(!more)}>{more ? "收起" : "全部 " + catalog.length + " 种"} <CaretRight size={12} /></button>
        <button type="button" className={remove ? "active" : ""} aria-pressed={remove} onClick={onRemove}>
          <MinusCircle size={15} /> 撤下蚂蚁
        </button>
      </div>
      <div className="ants-options" role="group" aria-label="选择要部署的蚂蚁">
        {ants.map((ant) => (
          <button type="button" key={ant.type} aria-pressed={!remove && choice === ant.type}
            className={ant.cost > food ? "costly" : ""} onClick={() => onChoose(ant.type)}>
            <img src={art + ant.type + ".webp"} alt="" loading="lazy" />
            <span>{names[ant.type]}<small><Leaf size={11} /> {ant.cost} 食物</small></span>
          </button>
        ))}
      </div>
    </div>
  );
}

export default function Ants({ course, courseKey }) {
  const [state, setState] = useState(openingAntsState);
  const [selected, setSelected] = useState(initialCell);
  const [choice, setChoice] = useState("Bodyguard");
  const [remove, setRemove] = useState(false);
  const [overview, setOverview] = useState(false);
  const [detail, setDetail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fault, setFault] = useState("");
  const [via, setVia] = useState(false);
  const [viewReset, setViewReset] = useState(0);
  const [frameNumber, setFrameNumber] = useState(0);
  const [lastRound, setLastRound] = useState(null);
  const [starting, setStarting] = useState(true);
  const engineRef = useRef(null);
  const busyRef = useRef(false);
  const boardRef = useRef(null);

  useEffect(() => {
    const engine = createAntsEngine();
    const session = { engine, ready: null };
    engineRef.current = session;
    // Fetch Python only after the browser has painted the cached opening board.
    session.ready = engine.reset("opening");
    session.ready.then(
      () => { if (engineRef.current === session) setStarting(false); },
      () => { if (engineRef.current === session) { setStarting(false); setFault("Python 对局暂时未载入。请点「重开中局」重试。"); } },
    );
    return () => {
      engineRef.current = null;
      engine.dispose();
    };
  }, []);

  useLayoutEffect(() => {
    const el = boardRef.current;
    if (!el) return;
    const media = window.matchMedia("(max-width: 720px)");
    const center = () => {
      if (overview || !media.matches) { el.scrollLeft = 0; return; }
      const target = el.querySelector(state.mode === "opening" ? '[data-lane="1"][data-col="2"]' : '[data-lane="1"][data-col="0"]');
      if (target) el.scrollLeft += target.getBoundingClientRect().left - el.getBoundingClientRect().left + (target.offsetWidth - el.clientWidth) / 2;
    };
    center();
    const observer = new ResizeObserver(center);
    observer.observe(el);
    return () => observer.disconnect();
  }, [overview, state.mode, viewReset]);

  function showBoard() {
    const board = boardRef.current;
    if (board && board.getBoundingClientRect().top < 0)
      board.closest(".ants-feature")?.scrollIntoView({ block: "start" });
  }

  async function act(command, ...args) {
    const session = engineRef.current;
    if (!session || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFault("");
    setVia(false);
    setLastRound(null);
    try {
      if (command === "reset") {
        const mode = args[0];
        session.ready = session.engine.reset(mode);
        const next = await session.ready;
        if (engineRef.current !== session) return;
        setState(next);
        setChoice(mode === "opening" ? "Bodyguard" : "Harvester");
        setSelected(mode === "opening" ? initialCell : [1, 0]);
        setRemove(false);
        setDetail(false);
        setOverview(false);
        setStarting(false);
        setViewReset((n) => n + 1);
        showBoard();
      } else {
        await session.ready;
        if (engineRef.current !== session) return;
        const next = await session.engine[command](...args);
        const frames = command === "round" ? next : [next];
        if (command === "step") setDetail(true);
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        for (const [i, frame] of frames.entries()) {
          if (engineRef.current !== session) return;
          setState(frame);
          setFrameNumber((n) => n + 1);
          if (command === "round" && !reduced && i < frames.length - 1)
            await new Promise((done) => window.setTimeout(done, 145));
        }
        if (command === "round" && engineRef.current === session && frames.length)
          setLastRound({ turn: state.turn, events: frames.map((frame) => frame.trace) });
      }
    } catch {
      if (engineRef.current === session) setFault("对局未能继续。请点「重开中局」重新连接 Python。");
    } finally {
      if (engineRef.current === session) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }

  const deployable = state.phase === "deploy" && !state.result;
  function useCell(lane, col) {
    if (busyRef.current) return;
    setSelected([lane, col]);
    if (deployable) remove ? act("remove", lane, col) : act("deploy", lane, col, choice);
  }
  const { trace } = state;
  const sourceTrace = via && trace.via ? trace.via : trace;
  const cell = state.board[selected[0]]?.[selected[1]];
  const cellContents = cell && occupants(cell);
  return (
    <section className="ants-feature" aria-label="Ants 游戏">
      <div className="ants-hud">
        <span className="ants-turn"><i /> 第 {state.turn} 回合 <small>{stage[state.phase]}</small></span>
        <span className="ants-food"><Leaf size={15} weight="fill" /> 食物 <b>{state.food}</b></span>
        <span className="ants-enemies">剩余蜂群 <b>{state.remainingBees}</b></span>
        <button className="ants-zoom" type="button" aria-pressed={overview} onClick={() => setOverview(!overview)}>
          {overview ? <ArrowsIn size={15} /> : <ArrowsOut size={15} />}{overview ? "近景" : "全局"}
        </button>
      </div>
      <Board state={state} selected={selected} boardRef={boardRef} overview={overview} onCell={useCell} frameNumber={frameNumber} />
      <div className="ants-command">
        <p className="ants-event" role="status">
          {fault || state.error || (busy && starting ? "正在启动 Python，随后执行这一步…" : trace.text)}
        </p>
        <div className="ants-actions">
          <button className="ants-step" disabled={busy || !!state.result} onClick={() => act("step")}><CaretRight size={15} weight="bold" /> 下一步</button>
          <button className="ants-round" disabled={busy || !!state.result} onClick={() => act("round")}><SkipForward size={15} weight="fill" /> 推进一回合</button>
        </div>
      </div>
      {lastRound && <details className="ants-recap">
        <summary>回看第 {lastRound.turn} 回合 · {lastRound.events.length} 个动作</summary>
        <ol>{lastRound.events.map((event, i) => <li key={i}>
          {event.text} <a target="_blank" rel="noreferrer" href={githubLink(course, event.file, event.line, event.endLine)}>ants.py L{event.line}</a>
        </li>)}</ol>
      </details>}
      <div className="ants-source">
        {detail && !state.result && <ol className="ants-phases" aria-label="当前动作在回合中的位置">
          {phases.map((phase, index) => <li key={phase} aria-current={phaseFor[trace.side || trace.kind] === index ? "step" : undefined}>{phase}</li>)}
        </ol>}
        {detail && <div className="ants-trace-heading"><span>当前动作 <code>{trace.symbol}</code></span>
          {trace.via && <button onClick={() => setVia(!via)}>{via ? "查看行动源码" : "查看容器调用"}</button>}
        </div>}
        <SourceView course={course} courseKey={courseKey} question={sourceQuestion}
          step={{ path: trace.file, lines: [sourceTrace.line, sourceTrace.endLine || sourceTrace.line] }} />
      </div>
      <AntPicker catalog={state.catalog} food={state.food} choice={choice} remove={remove}
        onChoose={(type) => { setChoice(type); setRemove(false); showBoard(); }}
        onRemove={() => { setRemove(!remove); showBoard(); }} />
      <div className="ants-cell-info">
        <span><Shield size={15} />{laneNames[selected[0]]}第 {selected[1] + 1} 格{cell?.water ? " · 水域" : ""} · {cellContents || "空格"}</span>
        {deployable && <span>{remove ? "点格子撤下其中的蚂蚁" : "点格子部署" + names[choice]}</span>}
      </div>
      <div className="ants-footer">
        <span>{state.nextWave ? "下一波 · 第 " + state.nextWave.turn + " 回合，" + state.nextWave.count + " 只" + names[state.nextWave.types[0]] : "蜂巢已无后续增援"}</span>
        <button type="button" disabled={busy} onClick={() => act("reset", "opening")}><ArrowClockwise size={14} />重开中局</button>
        <button type="button" disabled={busy} onClick={() => act("reset", "fresh")}><Flag size={14} />从空棋盘开始</button>
      </div>
    </section>
  );
}
