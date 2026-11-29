import React, { useEffect, useMemo, useRef, useState } from "react";

const countFormat = new Intl.NumberFormat("en-US");
const ppmFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const smallPpmFormat = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 3 });

export const formatCount = (count) => countFormat.format(count);
export const formatPpm = (value) =>
  value > 0 && value < 0.01 ? smallPpmFormat.format(value) : ppmFormat.format(value);

function closestYear(years, target) {
  return years.reduce((best, year) =>
    Math.abs(year - target) < Math.abs(best - target) ? year : best, years[0]);
}

export function cursorFor(series, year, addedWord) {
  const added = series.find((item) => item.word === addedWord);
  const candidates = added?.points.length ? [added] : series;
  return closestYear(candidates.flatMap((item) => item.points.map((point) => point.year)), year);
}

function verticalTicks(max) {
  if (max === 0) return [0, 0.25, 0.5, 0.75, 1];
  const magnitude = 10 ** Math.floor(Math.log10(max / 4));
  const step = [1, 2, 2.5, 5, 10].find((n) => n * magnitude >= max / 4) * magnitude;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => Number((i * step).toPrecision(8)));
}

function yearTicks(start, end, width) {
  const steps = Math.min(end - start, width < 420 ? 2 : width < 600 ? 4 : 5);
  if (steps === 0) return [start];
  return Array.from({ length: steps + 1 }, (_, i) => Math.round(start + i * (end - start) / steps));
}

export function seriesPath(points, x, y) {
  return points.map((point, i) => {
    const command = points[i - 1]?.year === point.year - 1 ? "L" : "M";
    return command + x(point.year).toFixed(2) + "," + y(point.perMillion).toFixed(2);
  }).join(" ");
}

const ink = (index) => "ng-ink-" + (index % 7);
const dashes = ["", "", "9 6", "2 6", "9 5 2 5"];
const dash = (index) => dashes[index % dashes.length] || undefined;

export default function FrequencyChart({ result, year, setYear, added, chartRef }) {
  const { series, start, end } = result;
  const svg = useRef(null);
  const [width, setWidth] = useState(720);
  const years = useMemo(() =>
    [...new Set(series.flatMap((item) => item.points.map((point) => point.year)))].sort((a, b) => a - b),
  [series]);
  const ticks = useMemo(() => {
    const max = series.reduce((highest, item) =>
      item.points.reduce((m, point) => Math.max(m, point.perMillion), highest), 0);
    return verticalTicks(max);
  }, [series]);
  const readout = series.map((item, index) => ({
    word: item.word, index, point: item.points.find((point) => point.year === year),
  })).filter((item) => item.point);
  useEffect(() => {
    if (!svg.current) return;
    const measure = () => {
      const next = Math.round(svg.current?.getBoundingClientRect().width || 0);
      if (next > 0) setWidth(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(svg.current);
    return () => observer.disconnect();
  }, [Boolean(years.length)]);
  const height = width < 440 ? 176 : 218;
  const longestTick = Math.max(...ticks.map((value) => smallPpmFormat.format(value).length));
  const left = Math.max(30, longestTick * 7 + 12), right = width - 18;
  const top = 15, bottom = height - 29;
  const x = (value) => start === end ? (right + left) / 2 : left + (value - start) / (end - start) * (right - left);
  const y = (value) => bottom - (value / ticks[ticks.length - 1]) * (bottom - top);
  function pointAt(event) {
    const bounds = svg.current.getBoundingClientRect();
    const location = (event.clientX - bounds.left) * width / bounds.width;
    const target = start + (location - left) / (right - left) * (end - start);
    setYear(closestYear(years, target));
  }
  function keyboard(event) {
    const index = years.indexOf(year);
    const targets = {
      ArrowLeft: index - 1, ArrowDown: index - 1, ArrowRight: index + 1, ArrowUp: index + 1,
      Home: 0, End: years.length - 1,
    };
    if (!(event.key in targets)) return;
    event.preventDefault();
    setYear(years[Math.max(0, Math.min(years.length - 1, targets[event.key]))]);
  }
  const spoken = readout.map(({ word, point }) =>
    word + " 出现 " + formatCount(point.count) + " 次，每百万词 " + formatPpm(point.perMillion) + " 次").join("。");
  return (
    <figure className="ng-chart-frame" id="plot" ref={chartRef} tabIndex={-1} aria-label="词频曲线">
      <figcaption className="ng-chart-head">
        <div>
          <strong>{start === end ? start : start + "–" + end}</strong>
          <span>每百万词出现次数</span>
        </div>
        <ul className="ng-legend" aria-label="图例">
          {series.map(({ word, known, points }, index) => (
            <li key={word} className={ink(index) + (word === added ? " ng-added" : "")}>
              {points.length > 0 && <svg aria-hidden="true" width="20" height="8"><path d="M1 4H19" strokeDasharray={dash(index)} /></svg>}
              {word}
              {word === added && <small>新加入</small>}
              {!points.length && <small>{known ? "区间无记录" : "语料未收录"}</small>}
            </li>
          ))}
        </ul>
      </figcaption>
      {years.length ? (
        <>
          <svg className="ng-plot" ref={svg} viewBox={"0 0 " + width + " " + height} width="100%" height={height}
            role="slider" tabIndex={0} aria-label="词频年份游标，用左右方向键逐年查看"
            aria-valuemin={years[0]} aria-valuemax={years[years.length - 1]} aria-valuenow={year}
            aria-valuetext={year + " 年。" + spoken} aria-orientation="horizontal" onKeyDown={keyboard}
            onPointerMove={(event) => { if (event.pointerType !== "touch") pointAt(event); }}
            onPointerDown={pointAt}>
            {ticks.map((value) => (
              <g key={value} className="ng-axis">
                <line x1={left} x2={right} y1={y(value)} y2={y(value)} />
                <text x={left - 8} y={y(value)} dy="0.33em" textAnchor="end">{smallPpmFormat.format(value)}</text>
              </g>
            ))}
            <path className="ng-baseline" d={"M" + left + " " + top + "V" + bottom + "H" + right} />
            {yearTicks(start, end, width).map((label) => (
              <text className="ng-year" key={label} x={x(label)} y={bottom + 19} textAnchor="middle">{label}</text>
            ))}
            {year != null && <line className="ng-cursor" x1={x(year)} x2={x(year)} y1={top} y2={bottom} />}
            {series.map(({ word, points }, index) => points.length > 0 && (
              <g key={word} className={ink(index) + (word === added ? " ng-highlight-curve" : "")}
                data-word={word}>
                <path className="ng-curve" d={seriesPath(points, x, y)} strokeDasharray={dash(index)} />
                {points.map((point, p) =>
                  points[p - 1]?.year !== point.year - 1 && points[p + 1]?.year !== point.year + 1 &&
                  <circle className="ng-isolated-point" key={point.year} cx={x(point.year)} cy={y(point.perMillion)} r={3} />)}
              </g>
            ))}
            {readout.map(({ word, index, point }) =>
              <circle className={"ng-dot " + ink(index)} key={word} cx={x(year)} cy={y(point.perMillion)} r={4} />)}
            {year != null && (
              <text className="ng-cursor-year"
                x={x(year) + (x(year) > right - 42 ? -5 : 5)} y={top + 10}
                textAnchor={x(year) > right - 42 ? "end" : "start"}>{year}</text>
            )}
          </svg>
          <div className="ng-readout" aria-label={year + " 年的观测值"}>
            <strong>{year}</strong>
            <ul>
              {readout.map(({ word, index, point }) => (
                <li key={word} className={ink(index)}>
                  <i aria-hidden="true" /><b>{word}</b>
                  <span>{formatCount(point.count)} 次 <span className="ng-ratio">· {formatPpm(point.perMillion)} / 百万</span></span>
                </li>
              ))}
            </ul>
          </div>
        </>
      ) : <div className="ng-chart-empty">没有可绘制的年份。可更换单词或调整起止年份。</div>}
    </figure>
  );
}
