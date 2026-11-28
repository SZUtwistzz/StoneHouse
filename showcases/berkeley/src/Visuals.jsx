import React, { useEffect, useRef } from "react";
import { ArrowBendDownRight, ArrowRight, WaveSine } from "@phosphor-icons/react";

export function Cells({ cells = [], active = [], columns }) {
  if (!cells.length) return null;
  const grid = columns > 1 && columns <= 20;
  return (
    <div
      className={"cells" + (grid ? " grid-cells" : "")}
      style={grid ? { "--cols": columns } : undefined}
    >
      {cells.map((cell, i) => (
        <span className={active?.includes(i) ? "cell on" : "cell"} key={i}>
          {String(cell) || "∅"}
        </span>
      ))}
    </div>
  );
}
const editLabels = { insert: "插入", delete: "删除", replace: "替换" };
export function CatsResult({ values, data }) {
  const alignment = data.alignment,
    ops = alignment?.ops || [];
  const changes = ops.flatMap((op, i) =>
    op === "match"
      ? []
      : [
          editLabels[op] +
            " " +
            (op === "replace"
              ? alignment.left[i] + "→" + alignment.right[i]
              : alignment.right[i] || alignment.left[i]),
        ],
  );
  function word(side, fallback) {
    if (!alignment) return fallback || "∅";
    const letters = alignment[side].map((c, i) =>
      c ? (
        <span key={i} className={ops[i] === "match" ? "" : "changed"}>
          {c}
        </span>
      ) : null,
    );
    return letters.some(Boolean) ? letters : "∅";
  }
  return (
    <div className="cats-result">
      <div className="word-comparison">
        <span className="big-word">{word("left", values.typed)}</span>
        <ArrowRight size={59} weight="regular" />
        <span className="big-word">{word("right", values.target)}</span>
      </div>
      <div className="edit-metrics">
        <span>
          {data.exceeded
            ? "已超过编辑上限"
            : changes.length
              ? changes.slice(0, 3).join(" · ") + (changes.length > 3 ? " …" : "")
              : "无需编辑"}
        </span>
        <span className="metric-separator" aria-hidden="true" />
        <span>
          {data.exceeded ? "递归返回值" : "编辑距离"} <b>{data.distance}</b>
        </span>
      </div>
    </div>
  );
}

function StringDiagram({ plucks, frequency }) {
  const ref = useRef(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let frame = 0;
    const motion = plucks > 0 && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();
    function draw(now) {
      const bounds = canvas.getBoundingClientRect(),
        w = bounds.width,
        h = bounds.height;
      if (!w || !h) return;
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
      }
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const x0 = 15,
        x1 = w - 15,
        y = h * 0.68,
        span = x1 - x0;
      const elapsed = motion ? Math.min(1, (now - start) / 240) : 1;
      const amplitude = h * (0.4 + (1 - elapsed) * Math.sin(elapsed * Math.PI * 4) * 0.22);
      ctx.setLineDash([4, 5]);
      ctx.strokeStyle = "#465766";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.lineTo(x1, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.lineWidth = 3;
      ctx.shadowBlur = 12;
      ctx.shadowColor = "#12c5cf";
      ctx.strokeStyle = "#32e5ee";
      for (let i = 0; i <= 150; i++) {
        const t = i / 150;
        const dy = Math.pow(Math.sin(Math.PI * t), 1.8) * amplitude;
        if (i === 0) ctx.moveTo(x0, y);
        else ctx.lineTo(x0 + span * t, y - dy);
      }
      ctx.stroke();
      ctx.shadowBlur = 0;
      for (const x of [x0, x1]) {
        ctx.fillStyle = "#52606b";
        ctx.fillRect(x - 3.5, y - 13, 7, 26);
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, 2 * Math.PI);
        ctx.fillStyle = "#e7f8fb";
        ctx.fill();
      }
      if (elapsed < 1) frame = requestAnimationFrame(draw);
    }
    draw(performance.now());
    const observer = new ResizeObserver(() => draw(performance.now()));
    observer.observe(canvas);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [plucks, frequency]);
  return (
    <canvas
      className="string-figure"
      ref={ref}
      role="img"
      aria-label={frequency + " 赫兹吉他弦振动示意"}
    />
  );
}
export function GuitarResult({ values, step, plucks }) {
  const full = String(values.samples ?? "")
    .split(/[,，、\n]/)
    .map((v) => v.trim())
    .filter(Boolean);
  return (
    <div className="guitar-result">
      <div className="string-caption">
        <WaveSine size={18} /> <span>{values.frequency} Hz</span>
      </div>
      <StringDiagram plucks={plucks} frequency={values.frequency} />
      <div className="buffer-row">
        {step && (
          <span className="removed-sample">
            <small>已移出</small>
            {full[0]}
          </span>
        )}
        <span className="buffer-label">
          <ArrowBendDownRight size={16} /> 队首
        </span>
        <div className="buffer-queue">
          {(step?.cells?.length ? step.cells : full).slice(0, 5).map((cell, i) => (
            <span key={i} className={step?.active?.includes(i) || (!step && i === 0) ? "on" : ""}>
              {cell}
            </span>
          ))}
          {!step && <span>…</span>}
        </div>
      </div>
    </div>
  );
}

function ExtraGraph({ graph, activeNodes = [] }) {
  const nodes = graph.nodes.slice(0, 24);
  const id = (n) => String(typeof n === "object" ? (n.id ?? n.label) : n);
  const positions = new Map(
    nodes.map((node, i) => [
      id(node),
      {
        x: Number.isFinite(node.x)
          ? 20 + node.x * 440
          : 240 + 170 * Math.cos((i * 2 * Math.PI) / nodes.length),
        y: Number.isFinite(node.y)
          ? 10 + node.y * 166
          : 96 + 65 * Math.sin((i * 2 * Math.PI) / nodes.length),
      },
    ]),
  );
  return (
    <svg className="data-graph" viewBox="0 0 480 194" role="img" aria-label="当前查询的词义关系图">
      {graph.edges.map((edge, i) => {
        const a = positions.get(id(edge.from ?? edge[0])),
          b = positions.get(id(edge.to ?? edge[1]));
        return a && b && <line key={i} x1={a.x} x2={b.x} y1={a.y} y2={b.y} />;
      })}
      {nodes.map((node) => {
        const p = positions.get(id(node)),
          active = activeNodes.includes(id(node));
        return (
          <g key={id(node)} className={active ? "graph-active" : ""}>
            <circle cx={p.x} cy={p.y} r={active ? 7 : 4} />
            <text x={p.x} y={p.y + 17} textAnchor="middle">
              {node.label ?? id(node)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
export function ExtraVisual({ data }) {
  if (Array.isArray(data.tree) && data.tree.length) return <TreeView tree={data.tree} />;
  if (data.series?.some((s) => s.points?.length)) return <SeriesPlot series={data.series} />;
  if (Array.isArray(data.bars) && data.bars.length) {
    const max = Math.max(1e-10, ...data.bars.map((b) => Math.abs(b.value)));
    return (
      <div className="data-bars" aria-label="逐年数据">
        {data.bars.slice(0, 32).map((b, i) => (
          <div key={i}>
            <span>{b.label}</span>
            <i style={{ width: (Math.abs(b.value) / max) * 100 + "%" }} />
            <small>{b.value}</small>
          </div>
        ))}
      </div>
    );
  }
  if (data.graph?.nodes?.length && data.graph.edges)
    return <ExtraGraph graph={data.graph} activeNodes={data.activeNodes} />;
  if (data.geometry?.rects?.length) {
    const { bounds, rects } = data.geometry,
      w = bounds?.width || bounds?.w || 90,
      h = bounds?.height || bounds?.h || 50;
    return (
      <svg className="map-figure" viewBox={"0 0 " + w + " " + h} role="img" aria-label="房间坐标示意">
        {rects.map((r, i) => (
          <rect
            key={i}
            className={(r.kind || "") + (r.active ? " active" : "")}
            x={r.x}
            y={h - r.y - (r.h || r.height)}
            width={r.w || r.width}
            height={r.h || r.height}
          />
        ))}
      </svg>
    );
  }
  return null;
}

function TreeView({ tree }) {
  const nodes = [],
    edges = [];
  let leaves = 0,
    depth = 0;
  function place(node, level) {
    if (!Array.isArray(node) || !node.length) return null;
    depth = Math.max(depth, level);
    const children = node
      .slice(1)
      .map((c) => place(c, level + 1))
      .filter(Boolean);
    const current = {
      value: String(node[0]),
      level,
      x: children.length ? (children[0].x + children.at(-1).x) / 2 : leaves++,
    };
    nodes.push(current);
    children.forEach((c) => edges.push([current, c]));
    return current;
  }
  place(tree, 0);
  const x = (n) => 20 + (leaves > 1 ? n.x / (leaves - 1) : 0.5) * 440,
    y = (n) => 18 + n.level * 37;
  return (
    <svg
      className="tree-figure"
      viewBox={"0 0 480 " + (40 + depth * 37)}
      role="img"
      aria-label="树的节点和分支"
    >
      {edges.map(([a, b], i) => (
        <line key={i} x1={x(a)} y1={y(a)} x2={x(b)} y2={y(b)} />
      ))}
      {nodes.map((n, i) => (
        <g key={i}>
          <circle cx={x(n)} cy={y(n)} r="10" />
          <text x={x(n)} y={y(n) + 3.5} textAnchor="middle">
            {n.value}
          </text>
        </g>
      ))}
    </svg>
  );
}
function SeriesPlot({ series }) {
  const labels = [...new Set(series.flatMap((s) => s.points.map((p) => String(p.label))))].sort();
  const max = Math.max(1e-15, ...series.flatMap((s) => s.points.map((p) => Math.abs(p.value))));
  const x = (p) => 28 + (400 * labels.indexOf(String(p.label))) / Math.max(1, labels.length - 1),
    y = (p) => 100 - (78 * p.value) / max;
  return (
    <figure className="series-figure">
      <svg viewBox="0 0 455 129" role="img" aria-label="各词按年份排列的相对词频">
        <path d="M28 12V100H433" fill="none" stroke="#586470" />
        {series.map((s, i) => (
          <g key={s.label} style={{ color: ["var(--accent)", "#eba7fc", "#fac680"][i % 3] }}>
            <polyline
              points={s.points.map((p) => x(p) + "," + y(p)).join(" ")}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            />
            {s.points.map((p) => (
              <circle key={p.label} cx={x(p)} cy={y(p)} r="3" fill="currentColor">
                <title>{s.label + " · " + p.label + " · " + p.value}</title>
              </circle>
            ))}
          </g>
        ))}
        {labels
          .filter((_, i) => labels.length < 8 || i === 0 || i === labels.length - 1)
          .map((l) => (
            <text key={l} x={x({ label: l })} y="118" fill="#c4d0dc" fontSize="10" textAnchor="middle">
              {l}
            </text>
          ))}
      </svg>
      <figcaption>{series.map((s) => s.label).join(" · ")}</figcaption>
    </figure>
  );
}
export function BoardEditor({ value, change }) {
  const rows = String(value)
    .replaceAll("\r", "")
    .trim()
    .split("\n")
    .map((r) => r.trim());
  if (
    !rows.length ||
    rows.length > 20 ||
    !rows.every((r) => /^[01]{1,20}$/.test(r) && r.length === rows[0].length)
  )
    return null;
  function toggle(y, x) {
    const copy = rows.slice();
    copy[y] = rows[y].slice(0, x) + (rows[y][x] === "1" ? "0" : "1") + rows[y].slice(x + 1);
    change(copy.join("\n"));
  }
  return (
    <div className="board-editor" style={{ "--cols": rows[0].length }} aria-label="点格子改变细胞状态">
      {rows.flatMap((r, y) =>
        Array.from(r, (v, x) => (
          <button
            key={y + "-" + x}
            type="button"
            aria-label={"第 " + (y + 1) + " 行第 " + (x + 1) + " 列"}
            aria-pressed={v === "1"}
            className={v === "1" ? "alive" : ""}
            onClick={() => toggle(y, x)}
          />
        )),
      )}
    </div>
  );
}
