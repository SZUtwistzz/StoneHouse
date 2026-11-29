import React from "react";
import { ArrowClockwise, ArrowLeft, ArrowRight, ArrowSquareOut, Code } from "@phosphor-icons/react";
import SourceView from "../SourceView.jsx";
import { formatCount, formatPpm } from "./ngordnet-chart.jsx";

const ngrams = "proj2a/src/ngrams/NGramMap.java";
const historyText = "proj2a/src/main/HistoryTextHandler.java";
const graph = "proj2b/src/main/Graph.java";
const wordnet = "proj2b/src/main/WordNetReader.java";
const step = (title, detail, path, first, last) => ({ title, detail, path, lines: [first, last] });

export function historySteps(result, year, added) {
  const { start, end, series, mode } = result;
  const text = mode === "text";
  const words = series.map((row) => row.word).join("、");
  const sample = series.find((row) => row.word === added) || series.find((row) => row.points.length) || series[0];
  const point = sample.points.find((p) => p.year === year) || sample.points[0];
  const interval = start + "–" + end + "，包含首尾两年。";
  const stages = [text
    ? step("读取查询", "浏览器为 " + words + " 分别调用文本处理器。这里读入 " + sample.word + " 和年份 " + interval,
        historyText, 19, 22)
    : step("读取查询", "浏览器按词调用 countHistory。当前词为 " + sample.word + "，查询年份为 " + interval,
        ngrams, 67, 70)];
  if (!sample.known) {
    stages.push(step("检查词索引", "词频索引中没有 " + sample.word + "。weightHistory 在查询入口直接返回空的时间序列。",
      ngrams, 118, 120));
  } else {
    stages.push(step("逐年筛选", sample.word + " 已收录。按闭区间筛选后，共保留 " + sample.points.length +
      " 个有记录的年份。", ngrams, text ? 122 : 73, text ? 125 : 76));
    if (point)
      stages.push(step("换算相对频率",
        point.year + " 年，" + sample.word + " 出现 " + formatCount(point.count) +
        " 次。Java 把这个计数除以当年语料的总词数。换成图上的单位是每百万词 " + formatPpm(point.perMillion) + " 次。",
        ngrams, 125, 129));
    else
      stages.push(step("返回空区间", sample.word + " 的记录都在 " + start + "–" + end +
        " 之外。循环结束时尚未写入任何年份，方法返回空的时间序列。", ngrams, 131, 132));
  }
  if (text)
    stages.push(step("输出原始文本", "Java 将 " + sample.word +
      " 和按年份排列的相对频率拼成一行。浏览器按输入词的顺序显示各行，花括号里的值保留原始比例。",
      historyText, 26, 34));
  else if (point)
    stages.push(step("返回时间序列", "weightHistory 返回 " + sample.word + " 的 " + sample.points.length +
      " 个年值。作品集把这些年值绘成 SVG 曲线，游标同时显示 countHistory 返回的原始计数。",
      ngrams, 129, 132));
  return stages;
}

export function graphSteps({ word, senses, node, parent, children }) {
  if (!node) return [{
    title: "查找词义索引",
    detail: "浏览器在课程词义索引中找不到 " + word + "，查询在这里返回空结果。",
    browserSource: "/projects/course-assets/ngordnet/worker.js",
  }];
  const stages = [step("按词找编号", word + " 对应 " + senses.map((sense) => "#" + sense.id).join("、") +
    "。每个编号代表一种词义。", wordnet, 60, 69)];
  const firstNeighbor = children?.[0];
  const from = parent || (firstNeighbor && node);
  const to = parent ? node : firstNeighbor;
  if (from && to)
    stages.push(step("沿一条有向边", "#" + from.id + "（" + from.words[0] + "）的直接下位词义包括 #" +
      to.id + "（" + to.words[0] + "）。图中连线来自这条邻接记录。", graph, 20, 26));
  if (children)
    stages.push(step("读取下一层", "#" + node.id + " 的邻接集合有 " + children.length + " 个直接下位词义。" +
      (firstNeighbor ? "其中包括 #" + firstNeighbor.id + "（" + firstNeighbor.words[0] + "）。" : "这条分支到此结束。"),
      graph, 29, 31));
  return stages;
}

export default function QueryTrace({ course, courseKey, result, year, added, pointViewed, graphContext, position, setPosition }) {
  const pointWord = pointViewed && result.series.find((item) => item.points.some((point) => point.year === year))?.word;
  const steps = graphContext ? graphSteps(graphContext) : historySteps(result, year, pointWord || added);
  const active = position == null ? null : Math.min(position, steps.length - 1);
  const current = active == null ? null : steps[active];
  const observed = pointWord && !graphContext && steps.find((action) => action.path === ngrams && action.lines[0] === 125);
  const preview = current || observed || (graphContext && graphContext.children ? steps.at(-1) : steps[0]);
  const question = preview.path && { path: preview.path, start: preview.lines[0], end: preview.lines[1], status: "ready" };
  const last = active === steps.length - 1;
  return (
    <section className="ng-trace" aria-label={preview.browserSource ? "浏览器查询过程" : "Java 运行过程"}>
      <header className="ng-trace-head">
        <h2><Code size={20} aria-hidden="true" /> {graphContext ? "词义遍历过程" : "词频查询过程"}</h2>
        <div className="step-actions">
          {active != null && (
            <button type="button" className="icon-button" aria-label="上一步"
              onClick={() => setPosition(active ? active - 1 : null)}><ArrowLeft size={17} /></button>
          )}
          <button type="button" className="primary next-button" onClick={() => setPosition(last ? 0 : (active ?? -1) + 1)}>
            {last ? "重新演示" : "下一步"} {last ? <ArrowClockwise size={16} /> : <ArrowRight size={17} />}
          </button>
        </div>
      </header>
      {current && (
        <div className="ng-trace-detail" aria-live="polite" aria-atomic="true">
          <span>{String(active + 1).padStart(2, "0")} / {String(steps.length).padStart(2, "0")}</span>
          <div><h3>{current.title}</h3><p>{current.detail}</p></div>
        </div>
      )}
      {preview.browserSource
        ? <div className="source-card" aria-label="词义索引查询源码">
            <div className="source-top">
              <span className="filename"><Code size={17} /> worker.js · lookupSenses</span>
              <a className="source-link" href={preview.browserSource} target="_blank" rel="noreferrer">
                查看浏览器代码 <ArrowSquareOut size={15} />
              </a>
            </div>
          </div>
        : <SourceView course={course} courseKey={courseKey} question={question} step={preview} />}
    </section>
  );
}
