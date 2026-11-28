import { bracket, check, exercise, field, integer, list, number, output, step } from "./common.js";

const base = "proj2a/src/";
const ngram = base + "ngrams/NGramMap.java",
  ts = base + "ngrams/TimeSeries.java";
const years = (a = 2005, b = 2008) => [
  number("startYear", "起始年份", a, 0, 9999),
  number("endYear", "结束年份", b, 0, 9999),
];
const wordField = (initial) => field("word", "查询词", initial);
const wordsField = (initial) => field("words", "查询词，用逗号分隔", initial);
const range = (v) => [integer(v.startYear, "起始年份"), integer(v.endYear, "结束年份")];
const inRange = (year, a, b) => year >= a && year <= b;
const sorted = (map) => [...map.entries()].sort((a, b) => a[0] - b[0]);
const entries = (pairList) => new Map(pairList);
const bars = (map) =>
  sorted(map)
    .filter(([, value]) => Number.isFinite(value))
    .map(([year, value]) => ({ label: String(year), value }));
const cells = (map) => sorted(map).map(([year, value]) => `${year} · ${javaDouble(value)}`);
const frame = (text, a, b, map) => step(text, a, b, cells(map), [], { bars: bars(map) });
const mapOutput = (map, steps) => output(mapText(map), steps, cells(map), { bars: bars(map) });

function javaDouble(value) {
  if (!Number.isFinite(value)) return String(value);
  if (Object.is(value, -0)) return "-0.0";
  const abs = Math.abs(value);
  if (abs !== 0 && (abs >= 1e7 || abs < 1e-3)) {
    const [mant, exp] = value.toExponential().split("e");
    return (mant.includes(".") ? mant : mant + ".0") + "E" + Number(exp);
  }
  return Number.isInteger(value) ? value + ".0" : String(value);
}
function mapText(map) {
  return (
    "{" +
    sorted(map)
      .map(([y, v]) => y + "=" + javaDouble(v))
      .join(", ") +
    "}"
  );
}

const counts = new Map([
  [
    "request",
    entries([
      [2005, 646179],
      [2006, 677820],
      [2007, 697645],
      [2008, 795265],
    ]),
  ],
  [
    "fish",
    entries([
      [1865, 136497],
      [1922, 444924],
    ]),
  ],
  ["dog", entries([[1865, 75819]])],
  ["airport", entries([[2007, 175702]])],
]);
// The 2006 and 2007 integer totals are recoverable from the count and weight assertions.
// Only years with a course-supported denominator participate in the tiny normalization corpus.
const totals = entries([
  [1865, 2563919231],
  [2006, 27695491774],
  [2007, 28307904288],
]);
const weightNote =
  "归一化小样本含 1865、2006、2007 年，数值据 NGramMapTest 与 HistoryTextHandlerTest 的断言。";
const weights = (word, a, b) =>
  entries(
    sorted(counts.get(word) ?? new Map())
      .filter(([y]) => totals.has(y) && inRange(y, a, b))
      .map(([y, c]) => [y, c / totals.get(y)]),
  );

function countHistory(all) {
  const start = all ? 88 : 67,
    end = all ? 99 : 80;
  return exercise({
    id: all ? "count-history-all" : "count-history",
    title: all ? "复制一个词的全年计数" : "按年份查询词频",
    path: ngram,
    start,
    end,
    related: { label: "课程样本与区间断言", path: "proj2a/tests/NGramMapTest.java", start: 18, end: 42 },
    summary: all
      ? "全年重载返回新的时间序列。此处使用课程测试里可核对的年份，request 有四个记录。"
      : "课程 NGramMapTest 中的 request 四年样本。将区间缩到 2006–2007，可得到 677820 和 697645 次。",
    fields: [wordField("request"), ...(all ? [] : years())],
    action: all ? "复制计数" : "筛选年份",
    run(v) {
      const word = String(v.word).trim(),
        src = counts.get(word),
        dest = new Map(),
        steps = [];
      if (!src)
        return mapOutput(dest, [
          frame("词不在样本索引中，返回空序列。", all ? 90 : 69, all ? 91 : 70, dest),
        ]);
      const [a, b] = all ? [-Infinity, Infinity] : range(v);
      for (const [y, count] of sorted(src)) {
        const keep = inRange(y, a, b);
        if (keep) dest.set(y, count);
        steps.push(
          frame(
            keep ? `保留 ${y} 年的 ${count} 次。` : `${y} 年在所选区间之外，跳过。`,
            all ? 94 : 73,
            all ? 96 : keep ? 76 : 75,
            dest,
          ),
        );
      }
      steps.push(frame("返回独立的年份与计数副本。", all ? 98 : 79, all ? 98 : 79, dest));
      return mapOutput(dest, steps);
    },
  });
}
function weightHistory(all) {
  return exercise({
    id: all ? "weight-history-all" : "weight-history",
    title: all ? "复制单词全部相对频率" : "按年归一化词频",
    path: ngram,
    start: all ? 140 : 118,
    end: all ? 153 : 133,
    related: {
      label: "fish 的计数、分母与比值",
      path: "proj2a/tests/NGramMapTest.java",
      start: 52,
      end: 65,
    },
    summary: weightNote + " 每年的词计数除以同年的总词数。",
    fields: [wordField("fish"), ...(all ? [] : years(1865, 1865))],
    action: "计算相对频率",
    run(v) {
      const word = String(v.word).trim(),
        [a, b] = all ? [-Infinity, Infinity] : range(v);
      const available = sorted(counts.get(word) ?? new Map()).filter(([y]) => totals.has(y));
      const dest = new Map(),
        rows = [];
      if (!available.length)
        return mapOutput(dest, [
          frame("这个词没有可归一化的样本记录。", all ? 142 : 120, all ? 142 : 120, dest),
        ]);
      for (const [y, c] of available) {
        if (!inRange(y, a, b)) {
          rows.push(frame(`跳过区间外的 ${y} 年。`, 123, 125, dest));
          continue;
        }
        const total = totals.get(y);
        dest.set(y, c / total);
        rows.push(
          frame(
            `${y} 年，${c} ÷ ${total} = ${javaDouble(c / total)}。`,
            all ? 147 : 126,
            all ? 150 : 129,
            dest,
          ),
        );
      }
      rows.push(frame("返回各年的相对频率。", all ? 152 : 132, all ? 152 : 132, dest));
      return mapOutput(dest, rows);
    },
  });
}
function summedWeight(all) {
  return exercise({
    id: all ? "summed-weight-all" : "summed-weight",
    title: all ? "合计多词的全部年份" : "累加多词的相对频率",
    path: ngram,
    start: all ? 177 : 160,
    end: all ? 186 : 171,
    related: {
      label: "fish 与 dog 的课程断言",
      path: "proj2a/tests/NGramMapTest.java",
      start: 57,
      end: 73,
    },
    summary: weightNote + " 每读一个词就调用 plus，把该词出现的年份并入结果。",
    fields: [wordsField("fish,dog"), ...(all ? [] : years(1865, 1865))],
    action: "逐词相加",
    run(v) {
      const dest = new Map(),
        rows = [],
        [a, b] = all ? [-Infinity, Infinity] : range(v);
      for (const word of list(v.words, 12)) {
        const part = weights(word, a, b);
        for (const [y, r] of part) dest.set(y, (dest.get(y) ?? 0) + r);
        rows.push(
          frame(`加入 ${word} 的 ${part.size} 个年份。`, all ? 181 : 166, all ? 183 : 168, dest),
        );
      }
      rows.push(frame("返回累加出的相对频率。", all ? 185 : 170, all ? 185 : 170, dest));
      return mapOutput(dest, rows);
    },
  });
}

function parseSeries(value) {
  const map = new Map();
  for (const token of list(value, 24)) {
    const pair = token.split(/[=:：]/);
    check(
      pair.length === 2 && pair[0].trim() && pair[1].trim() && Number.isFinite(Number(pair[1])),
      "时间序列请写成「1991=0,1992=100」。",
    );
    const y = integer(pair[0], "年份");
    check(Math.abs(y) <= 9999, "示例年份请填 −9999 至 9999。");
    map.set(y, Number(pair[1]));
  }
  return map;
}
const seriesField = field("series", "年份=数值", "1991=0,1992=100,1994=200");
const leftField = { ...seriesField, key: "left", label: "左序列，年份=数值" };
const rightField = field("right", "右序列，年份=数值", "1994=400,1995=500");
function seriesRead(data) {
  return exercise({
    id: data ? "series-data" : "series-years",
    title: data ? "按年读取数值" : "读取有序年份",
    summary: "遍历 TreeMap 的 entrySet。即使插入的年份乱序，years 和 data 仍按相同的年份顺序对应。",
    path: ts,
    start: data ? 65 : 49,
    end: data ? 74 : 59,
    fields: [seriesField],
    action: data ? "读取数值" : "读取年份",
    run(v) {
      const source = parseSeries(v.series),
        dest = [],
        rows = [];
      for (const [year, value] of sorted(source)) {
        dest.push(data ? javaDouble(value) : String(year));
        rows.push(
          step(`从 ${year} 的记录取出 ${dest.at(-1)}。`, data ? 68 : 53, data ? 70 : 55, dest, [
            dest.length - 1,
          ]),
        );
      }
      rows.push(step("返回按年份排列的列表。", data ? 73 : 58, data ? 73 : 58, dest));
      return output(bracket(dest), rows, dest);
    },
  });
}
function arithmetic(divide) {
  return exercise({
    id: divide ? "series-divide" : "series-plus",
    title: divide ? "两条时间序列逐年相除" : "两条时间序列逐年相加",
    path: ts,
    start: divide ? 123 : 85,
    end: divide ? 140 : 112,
    status: divide ? "partial" : "ready",
    related: {
      label: divide ? "提交中的相除样本" : "课程里的猫狗样本",
      path: "proj2a/tests/TimeSeriesTest.java",
      start: divide ? 71 : 17,
      end: divide ? 83 : 42,
    },
    summary: divide
      ? "提交只计算分母中存在的年份，缺失年份会被跳过。分母为零时保留 Java 浮点除法结果。"
      : "按课程猫和狗的数量样本逐年相加。只有一边出现的年份原样进入新序列。",
    fields: [leftField, divide ? { ...rightField, value: "1991=0,1992=100,1994=150" } : rightField],
    action: divide ? "逐年相除" : "逐年相加",
    run(v) {
      const l = parseSeries(v.left),
        r = parseSeries(v.right),
        dest = new Map(),
        rows = [];
      if (!l.size && !r.size)
        return mapOutput(dest, [
          frame("两个序列都为空，直接返回空序列。", divide ? 125 : 87, divide ? 126 : 88, dest),
        ]);
      for (const [y, num] of sorted(l)) {
        if (divide) {
          if (r.has(y)) dest.set(y, num / r.get(y));
          rows.push(
            frame(
              r.has(y) ? `${y} 年计算 ${num} / ${r.get(y)}。` : `右序列缺少 ${y} 年，提交跳过这一项。`,
              134,
              r.has(y) ? 136 : 134,
              dest,
            ),
          );
        } else {
          dest.set(y, num + (r.get(y) ?? 0));
          rows.push(
            frame(
              `${y} 年${r.has(y) ? "同时出现，写入和 " + dest.get(y) : "只在左边，复制 " + num}。`,
              93,
              100,
              dest,
            ),
          );
        }
      }
      if (!divide)
        for (const [y, num] of sorted(r))
          if (!l.has(y)) {
            dest.set(y, num);
            rows.push(frame(`补入右序列独有的 ${y} 年。`, 103, 107, dest));
          }
      rows.push(frame("返回新时间序列。", divide ? 139 : 111, divide ? 139 : 111, dest));
      return mapOutput(dest, rows);
    },
  });
}

function historyHandler(chart) {
  const path = base + "main/" + (chart ? "HistoryHandler" : "HistoryTextHandler") + ".java";
  return exercise({
    id: chart ? "history-chart" : "history-text",
    title: chart ? "向折线图提供序列" : "生成词频文本响应",
    path,
    start: chart ? 46 : 19,
    end: chart ? 59 : 35,
    related: {
      label: "request 与 airport 的课程样本",
      path: "proj2a/tests/HistoryTextHandlerTest.java",
      start: 29,
      end: 38,
    },
    summary:
      (chart
        ? "查看传入 Java 绘图库的标签与数据点。浏览器直接绘制这些样本点。"
        : "按课程 HistoryTextHandlerTest 查询 request 和 airport，逐行核对 Java 返回的文本。") +
      " 样本含 2006–2007 两年的归一化断言。",
    fields: [wordsField("request,airport"), ...years(2006, 2007)],
    action: chart ? "生成绘图数据" : "生成文本",
    run(v) {
      const [a, b] = range(v),
        words = list(v.words, 10),
        rows = [],
        labels = [],
        series = [],
        lines = [];
      for (const word of words) {
        const m = weights(word, a, b);
        labels.push(word);
        series.push({ label: word, points: bars(m) });
        lines.push(word + ": " + mapText(m));
        rows.push(
          step(
            `${word} 在区间内有 ${m.size} 个点。`,
            chart ? 51 : 26,
            chart ? 54 : 31,
            lines,
            [lines.length - 1],
            { series: [...series] },
          ),
        );
      }
      rows.push(
        step(
          chart ? "将标签与时间序列交给绘图库。" : "按输入顺序返回各行，每行以换行符结尾。",
          chart ? 56 : 34,
          chart ? 57 : 34,
          lines,
          [],
          { series },
        ),
      );
      const result = chart
        ? series
            .map(
              (s) =>
                s.label + " " + s.points.map((p) => `(${p.label}, ${javaDouble(p.value)})`).join(" "),
            )
            .join("\n")
        : lines.map((line) => line + "\n").join("");
      return output(result, rows, lines, { series });
    },
  });
}
const reader = exercise({
  id: "read-ngram-files",
  title: "建立词表和年度总数索引",
  path: ngram,
  start: 31,
  end: 58,
  summary: "两个内存输入分别代表词表和总数文件。相同词、年份再次出现时，TreeMap.put 会覆盖原计数。",
  fields: [
    field(
      "rows",
      "词表（每行：词 年份 计数，可用 Tab）",
      "fish\t1865\t136497\ndog\t1865\t75819",
      "textarea",
    ),
    field("totals", "各年总词数（每行：年份,计数）", "1865,2563919231", "textarea"),
  ],
  action: "读取样本",
  run(v) {
    const index = new Map(),
      totalMap = new Map(),
      rows = [];
    const lines = (s) => (String(s).trim() ? String(s).trim().split(/\n+/) : []);
    const wordLines = lines(v.rows),
      totalLines = lines(v.totals);
    check(wordLines.length + totalLines.length <= 22, "两份输入合计最多 22 行。");
    for (const line of wordLines) {
      const [word, year, n] = line.trim().split(/\s+/),
        y = integer(year, "年份"),
        c = Number(n);
      check(word && Number.isFinite(c), "词表每行需要一个词、一个年份和一个计数。");
      const exists = index.has(word);
      if (!exists) index.set(word, new Map());
      index.get(word).set(y, c);
      rows.push(
        step(
          `${exists ? "更新" : "建立"} ${word} 的记录，${y} 年计数为 ${c}。`,
          exists ? 46 : 38,
          exists ? 47 : 45,
          [word + " " + mapText(index.get(word))],
          [0],
        ),
      );
    }
    for (const line of totalLines) {
      const [year, n] = line.trim().split(/[,，]/),
        y = integer(year, "年份"),
        c = Number(n);
      check(n?.trim() && Number.isFinite(c), "总数每行需要「年份,计数」。");
      totalMap.set(y, c);
      rows.push(frame(`登记 ${y} 年总词数 ${c}。`, 51, 56, totalMap));
    }
    if (!rows.length) rows.push(step("两份输入都为空，两个索引保持为空。", 33, 36));
    const values = [...[...index].map(([w, m]) => w + " " + mapText(m)), "总数 " + mapText(totalMap)];
    return output(values.join("\n"), rows, values);
  },
});

export const ngrams = [
  countHistory(false),
  countHistory(true),
  weightHistory(false),
  weightHistory(true),
  summedWeight(false),
  summedWeight(true),
  exercise({
    id: "total-counts",
    title: "复制各年总词数",
    path: ngram,
    start: 104,
    end: 111,
    summary: "复制小样本 totalCountes 的所有条目。改变传入的总数记录，可检查复制的年份与数值。",
    fields: [field("series", "已读入的年份=总数", "1865=2563919231,2006=27695491774,2007=28307904288")],
    action: "复制总数",
    run(v) {
      const dest = new Map(),
        rows = [];
      for (const [y, c] of sorted(parseSeries(v.series))) {
        dest.set(y, c);
        rows.push(frame(`写入 ${y} 年的总数 ${c}。`, 106, 109, dest));
      }
      rows.push(frame("返回新时间序列。", 110, 110, dest));
      return mapOutput(dest, rows);
    },
  }),
  reader,
  exercise({
    id: "series-copy",
    title: "区间复制的边界",
    status: "debug",
    path: ts,
    start: 33,
    end: 44,
    summary: "构造函数接收起止年份，提交中的判断却固定使用 1400 和 2100。修改区间可复现这一差别。",
    fields: [seriesField, ...years(1992, 1992)],
    action: "按提交复制",
    run(v) {
      const [a, b] = range(v),
        dest = new Map(),
        rows = [step(`构造函数收到区间 ${a}–${b}。`, 33, 34)];
      for (const [y, c] of sorted(parseSeries(v.series))) {
        if (inRange(y, 1400, 2100)) dest.set(y, c);
        rows.push(
          frame(`用固定边界检查 ${y}，${dest.has(y) ? "复制此项" : "跳过此项"}。`, 36, 41, dest),
        );
      }
      return mapOutput(dest, rows);
    },
  }),
  seriesRead(false),
  seriesRead(true),
  arithmetic(false),
  arithmetic(true),
  historyHandler(false),
  historyHandler(true),
];
