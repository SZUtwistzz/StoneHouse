import React, { useEffect, useId, useRef, useState } from "react";
import {
  ArrowClockwise,
  ArrowLeft,
  ArrowRight,
  CaretDown,
  Code,
  ListNumbers,
  Play,
  SlidersHorizontal,
  SpeakerHigh,
} from "@phosphor-icons/react";
import { statusNames } from "./catalog.js";
import SourceView from "./SourceView.jsx";
import { sourceQuestion } from "./source-question.js";
import { BoardEditor, CatsResult, Cells, ExtraVisual, GuitarResult } from "./Visuals.jsx";
import { GuitarAudio } from "./guitar-audio.js";

export function defaultsOf(question) {
  return Object.fromEntries((question.fields || []).map((f) => [f.key, String(f.value ?? "")]));
}
function evaluate(question, values) {
  if (!question.run) return { steps: [], result: "" };
  try {
    return question.run(values);
  } catch {
    return { result: "这组输入无法演示，请检查输入格式。", steps: [], invalid: true };
  }
}

function Field({ field, value, change }) {
  const id = useId();
  const props = { id, name: field.key, value, onChange: (e) => change(e.target.value) };
  return (
    <label className={"input-field " + (field.type === "textarea" ? "long-field" : "")} htmlFor={id}>
      <span>{field.label}</span>
      {field.type === "select" ? (
        <select {...props}>
          {field.options.map((o) => {
            const key = typeof o === "string" ? o : o.value;
            return (
              <option key={key} value={key}>
                {typeof o === "string" ? o : o.label}
              </option>
            );
          })}
        </select>
      ) : field.type === "textarea" ? (
        <textarea
          {...props}
          rows={Math.min(4, Math.max(2, String(value).split("\n").length))}
          spellCheck={false}
        />
      ) : (
        <input
          {...props}
          type={field.type === "number" ? "number" : "text"}
          min={field.min}
          max={field.max}
          step="any"
          autoComplete="off"
          spellCheck={false}
        />
      )}
    </label>
  );
}

function CodeReading({ course, courseKey, question }) {
  const [line, setLine] = useState(question.start);
  const [files, setFiles] = useState(null),
    [choice, setChoice] = useState(null);
  const [caseIndex, setCaseIndex] = useState(0);
  const cases = question.evidenceQuestions || [];
  const path =
    question.revision && question.revision !== course.revision
      ? question.revision + "@" + question.path
      : question.path;
  const quiz =
    cases[caseIndex] ||
    (typeof files?.[path] === "string" && !question.evidenceOnly
      ? sourceQuestion(files[path], question.start, question.end)
      : null);
  const min = Number(question.start) || 1,
    max = Math.max(min, Number(question.end) || min);
  return (
    <>
      <div className="reading">
        <span className={"status " + question.status}>{statusNames[question.status]}</span>
        <p>
          {question.evidenceOnly
            ? "这项练习可通过下方课程题面查看。本次提交仅有仓库说明。"
            : question.status === "todo"
              ? "仓库保留了这道题的题面或接口。可以逐行查看当前提交。"
              : question.status === "course"
                ? "此处收录课程提供的材料，可以逐行查看源码。"
                : "逐行查看仓库中保存的实现和记录。"}
        </p>
        {cases.length > 1 && (
          <label className="input-field">
            选择推演小题
            <select
              value={caseIndex}
              onChange={(e) => {
                setCaseIndex(Number(e.target.value));
                setChoice(null);
              }}
            >
              {cases.map((c, i) => (
                <option key={i} value={i}>
                  {i + 1 + " · " + c.prompt}
                </option>
              ))}
            </select>
          </label>
        )}
        {quiz && (
          <div className="source-quiz">
            <strong>{quiz.prompt}</strong>
            {quiz.excerpt && <code>{quiz.excerpt}</code>}
            <div>
              {quiz.options.map((o) => (
                <button
                  key={o}
                  type="button"
                  aria-pressed={choice === o}
                  onClick={() => {
                    setChoice(o);
                    if (quiz.line && o === quiz.answer) setLine(quiz.line);
                  }}
                >
                  {o}
                </button>
              ))}
            </div>
            {choice && (
              <p role="status">
                {choice === quiz.answer
                  ? "答对了。" + quiz.explain
                  : cases.length
                    ? "可以重新选择，或打开课程解答核对。"
                    : "再对照下面的源码试一次。"}
              </p>
            )}
          </div>
        )}
        {max > min && (
          <div className="reading-controls">
            <label>
              查看第 <strong>{line}</strong> 行{" "}
              <input
                aria-label="源码行号"
                type="range"
                min={min}
                max={max}
                value={line}
                onChange={(e) => setLine(Number(e.target.value))}
              />
            </label>
          </div>
        )}
      </div>
      <SourceView {...{ course, courseKey, question }} onSource={setFiles} initialLines={[line, line]} />
    </>
  );
}

function StepDetails({ step, index, total, columns }) {
  return (
    <div id="step-detail" className="step-detail" aria-live="polite">
      <div className="step-title">
        <span>
          <ListNumbers size={19} /> 单步过程
        </span>
        <small>
          {String(index + 1).padStart(2, "0")} / {String(total).padStart(2, "0")}
        </small>
      </div>
      <div className="step-progress" aria-hidden="true">
        <i style={{ transform: `scaleX(${(index + 1) / total})` }} />
      </div>
      <div key={index} className="step-body">
        <p>{step.label}</p>
        <Cells cells={step.cells} active={step.active} columns={step.columns || columns} />
      </div>
    </div>
  );
}

export default function Playground(props) {
  const { courseKey, course, question, cats, guitar } = props;
  const [initial] = useState(() => defaultsOf(question));
  const [draft, setDraft] = useState(initial),
    [accepted, setAccepted] = useState(initial);
  const [data, setData] = useState(() => evaluate(question, initial)),
    [index, setIndex] = useState(-1);
  const [dirty, setDirty] = useState(false),
    [plucks, setPlucks] = useState(0),
    [audioError, setAudioError] = useState("");
  const instrument = useRef(null),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      instrument.current?.close();
    };
  }, []);
  function edit(key, value) {
    setDraft((old) => ({ ...old, [key]: value }));
    setDirty(true);
    setIndex(-1);
    setAudioError("");
  }
  function accept(stepping = false, sound = false) {
    const output = evaluate(question, draft);
    setData(output);
    setAccepted({ ...draft });
    setDirty(false);
    setAudioError("");
    setIndex(stepping && output.steps?.length ? 0 : -1);
    if (sound && output.steps?.length) {
      instrument.current ||= new GuitarAudio();
      setPlucks((p) => p + 1);
      const head = String(draft.samples)
        .split(/[,，、\n]/)
        .map(Number)
        .filter(Number.isFinite);
      instrument.current.pluck(Number(draft.frequency), head).catch(() => {
        if (alive.current) setAudioError("浏览器未能播放声音。仍可查看队列、逐步演算。");
      });
    }
  }
  function reset() {
    setDraft(initial);
    setAccepted(initial);
    setData(evaluate(question, initial));
    setIndex(-1);
    setDirty(false);
    setPlucks(0);
    setAudioError("");
    instrument.current?.close();
  }
  const fieldNode = (f) => (
    <Field key={f.key} field={f} value={draft[f.key]} change={(v) => edit(f.key, v)} />
  );
  if (!question.run) return <CodeReading {...{ course, courseKey, question }} />;
  const steps = data.steps || [],
    step = steps[index],
    last = steps.length > 0 && index === steps.length - 1;
  const visibleFields = question.fields.filter((f) =>
    cats ? f.key === "typed" || f.key === "target" : !guitar,
  );
  const extraFields = question.fields.filter((f) => !visibleFields.includes(f));
  const isBoard =
    courseKey === "cs61b" && question.id === "next-generation" && Object.hasOwn(draft, "board");
  const hasWord = cats && data.distance !== undefined,
    hasGuitar = guitar && steps.length > 0;
  const paramsId = "parameters",
    sourceDefault = cats ? [271, 271] : guitar ? [63, 64] : undefined;
  const action = cats ? "比较" : guitar ? "拨弦" : question.action || "运行";
  const actionButton = (
    <button className="primary action-button" type="submit">
      {guitar ? <SpeakerHigh size={19} /> : !cats ? <Play size={15} weight="fill" /> : null}
      {action}
    </button>
  );
  const shown = step || data.initial || data;
  return (
    <div className={"playground " + (cats ? "cats" : guitar ? "guitar" : "generic")}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (question.advanceAction && !dirty) {
            setIndex((i) => (i >= steps.length - 1 ? 0 : i + 1));
          } else accept(Boolean(question.advanceAction), guitar);
        }}
        noValidate
      >
        <div className="field-row">
          {visibleFields.map(fieldNode)}
          {actionButton}
        </div>
        {extraFields.length > 0 && (
          <details className="parameters">
            <summary>
              <SlidersHorizontal size={14} /> {guitar ? "调弦与采样" : "编辑上限"}
              <CaretDown size={12} />
            </summary>
            <div id={paramsId} className="field-row">
              {extraFields.map(fieldNode)}
            </div>
          </details>
        )}
        {isBoard && <BoardEditor value={draft.board} change={(v) => edit("board", v)} />}
        {courseKey === "cs61b" &&
          question.id === "one-cell" &&
          question.fields.find((f) => f.key === "state") && (
            <button
              type="button"
              className="one-grid"
              aria-label="切换唯一格的状态"
              onClick={() => {
                const opts = question.fields.find((f) => f.key === "state").options;
                edit(
                  "state",
                  opts.find((o) => o !== draft.state),
                );
              }}
            >
              {draft.state}
            </button>
          )}
      </form>
      <div className={"result-zone" + (dirty ? " dirty" : "")} aria-label="运算结果">
        {dirty && <span className="dirty-note">输入已修改，点「{action}」更新结果</span>}
        {hasWord ? (
          <CatsResult values={accepted} data={data} />
        ) : hasGuitar ? (
          <GuitarResult values={accepted} step={step} plucks={plucks} />
        ) : (
          <div className="generic-result" aria-live="polite">
            <span className="result-label">
              {data.invalid
                ? "输入提示"
                : question.advanceAction
                  ? "当前状态"
                  : question.status === "course"
                    ? "课程示例结果"
                    : "运行结果"}
            </span>
            <output>
              {question.advanceAction ? shown.result || step?.label || data.result : data.result}
            </output>
            <ExtraVisual
              data={
                shown.geometry || shown.bars || shown.graph || shown.tree || shown.series ? shown : data
              }
            />
            {!step && <Cells cells={shown.cells} active={shown.active} columns={data.columns} />}
          </div>
        )}
        {audioError && (
          <p className="input-message" role="status">
            {audioError}
          </p>
        )}
      </div>
      {step && <StepDetails step={step} index={index} total={steps.length} columns={data.columns} />}
      <SourceView
        {...{ courseKey, course, question }}
        step={step || question.initialSource}
        initialLines={sourceDefault}
      />
      <div className="step-controls">
        <div className="step-mode">
          <Code size={15} />
          <span>
            {step
              ? "第 " + (index + 1) + " / " + steps.length + " 步"
              : "逐步查看 " + (question.path.endsWith(".scm") ? "Scheme" : course.language) + " 源码"}
          </span>
        </div>
        <div className="step-actions">
          {index >= 0 && (
            <button
              className="icon-button"
              aria-label="上一步"
              onClick={() => setIndex((i) => Math.max(-1, i - 1))}
            >
              <ArrowLeft size={18} />
            </button>
          )}
          {(index >= 0 || dirty) && (
            <button className="icon-button" aria-label="重置示例" title="重置示例" onClick={reset}>
              <ArrowClockwise size={18} />
            </button>
          )}
          <button
            className="primary next-button"
            disabled={!dirty && !steps.length}
            aria-expanded={index >= 0}
            aria-controls={index >= 0 ? "step-detail" : undefined}
            onClick={() => {
              if (dirty) accept(true);
              else if (last) setIndex(0);
              else setIndex((i) => i + 1);
            }}
          >
            {last && !dirty ? "重新演示" : "下一步"}{" "}
            {last && !dirty ? <ArrowClockwise size={17} /> : <ArrowRight size={19} weight="bold" />}
          </button>
        </div>
      </div>
    </div>
  );
}
