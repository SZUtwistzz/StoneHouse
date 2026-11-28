import {
  bracket,
  check,
  exercise,
  field,
  integer,
  list,
  number,
  output,
  select,
  step,
} from "./common.js";

const base = "proj2b/src/main/";
const reader = base + "WordNetReader.java",
  graphPath = base + "Graph.java";
const synsets = [
  ["animal"],
  ["bird"],
  ["mammal"],
  ["pet", "companion"],
  ["finch"],
  ["dog", "domestic_dog"],
  ["cat", "domestic_cat"],
  ["crane"],
  ["machine"],
  ["crane", "lifting_crane"],
];
const edges = [
  [0, 1],
  [0, 2],
  [1, 4],
  [1, 7],
  [2, 5],
  [2, 6],
  [3, 4],
  [3, 5],
  [3, 6],
  [8, 9],
];
const positions = [
  [0.18, 0.09],
  [0.1, 0.42],
  [0.35, 0.42],
  [0.63, 0.1],
  [0.25, 0.85],
  [0.49, 0.85],
  [0.66, 0.85],
  [0.06, 0.85],
  [0.88, 0.09],
  [0.88, 0.64],
];
const nodes = synsets.map((words, id) => ({
  id: String(id),
  label: words[0],
  words: [...words],
  x: positions[id][0],
  y: positions[id][1],
}));
const graph = { nodes, edges: edges.map(([a, b]) => [String(a), String(b)]) };
const markedGraph = (ids) => ({
  graph: { ...graph, activeNodes: ids.map(String) },
  activeNodes: ids.map(String),
});
const sample = "演示小图，animal、pet、machine 为入口，crane 有鸟与机械两个词义。";
const vocabulary = new Map();
for (const [id, words] of synsets.entries())
  for (const w of words) {
    if (!vocabulary.has(w)) vocabulary.set(w, []);
    vocabulary.get(w).push(id);
  }
const children = (id) => edges.filter(([a]) => a === id).map(([, b]) => b);
const nodeCells = synsets.map((w, i) => i + " · " + w[0]);
const sorted = (values) => [...values].sort();
const nodeStep = (label, a, b, active) => step(label, a, b, nodeCells, active, markedGraph(active));
function reachable(id, seen = new Set(), onVisit) {
  if (seen.has(id)) return seen;
  seen.add(id);
  onVisit?.(id, new Set(seen));
  for (const child of children(id)) if (!seen.has(child)) reachable(child, seen, onVisit);
  return seen;
}
const asWords = (ids) => new Set([...ids].flatMap((id) => synsets[id]));
const wordSet = (word) => asWords(vocabulary.get(word).flatMap((id) => [...reachable(id)]));
const idsForWords = (words) => synsets.flatMap((row, i) => (row.some((w) => words.has(w)) ? [i] : []));
const firstWord = field("word", "起始词", "animal");
const secondWord = field("second", "求交的第二个词（可留空）", "");
const wordsField = field("words", "查询词，用逗号分隔", "animal,pet");

function solve(words) {
  let result = wordSet(words[0]);
  for (const word of words.slice(1)) {
    const other = wordSet(word);
    result = new Set([...result].filter((x) => other.has(x)));
  }
  return sorted(result);
}
function missingResult(word, multi, lines, steps = []) {
  const message = multi ? "Word '" + "' dose not exist in WordNet" : "Word does not exist in WordNet";
  const label = multi ? `查询中有未收录的词「${word}」。` : `索引里查不到「${word}」。`;
  return output(
    "IllegalArgumentException · " + message,
    [...steps, nodeStep(label, lines[0], lines[1], [])],
    [],
    { graph },
  );
}

function hyponyms(v, alwaysCommon = false) {
  const words = alwaysCommon
    ? list(v.words, 8)
    : [String(v.word).trim(), ...(String(v.second ?? "").trim() ? [String(v.second).trim()] : [])];
  const multi = alwaysCommon || words.length > 1,
    rows = [];
  if (!words.length)
    return output(
      "IllegalArgumentException · Words list cannot be null",
      [nodeStep("直接调用多词方法时，空列表会抛出异常。", 99, 100, [])],
      [],
      { graph },
    );
  const missing = words.find((w) => !vocabulary.has(w));
  if (missing !== undefined) return missingResult(missing, multi, multi ? [102, 104] : [75, 76]);
  let result = null;
  for (const [i, word] of words.entries()) {
    const ids = vocabulary.get(word);
    rows.push(nodeStep(`${word} 对应词义编号 ${ids.join("、")}。`, 79, 82, ids));
    const seen = new Set();
    for (const id of ids) {
      const walked = reachable(id);
      for (const k of walked) seen.add(k);
      rows.push(nodeStep(`从 ${id} 遍历，得到编号 ${[...walked].join("、")}。`, 82, 87, [...walked]));
    }
    const extracted = asWords(seen);
    rows.push(nodeStep(`将可达词义转成单词集合 ${bracket(sorted(extracted))}。`, 90, 95, [...seen]));
    if (i === 0) {
      result = extracted;
      if (multi)
        rows.push(nodeStep("用第一个词的下位词集合作为交集起点。", 108, 108, idsForWords(result)));
    } else {
      result = new Set([...result].filter((w) => extracted.has(w)));
      rows.push(
        nodeStep(`retainAll 后留下 ${bracket(sorted(result))}。`, 110, 112, idsForWords(result)),
      );
    }
  }
  const cells = sorted(result);
  return output(bracket(cells), rows, cells, markedGraph(idsForWords(result)));
}

function handler(v, is2c) {
  const words = list(v.words, 8),
    rows = [];
  rows.push(
    step(
      is2c
        ? `查询给出年份 ${v.startYear}–${v.endYear}、k=${v.k}。此方法只读取 words。`
        : "从查询对象读取单词列表。",
      20,
      21,
      words,
    ),
  );
  if (!words.length) return output("[]", [...rows, step("空列表直接返回 []。", 23, 24)], [], { graph });
  const unknown = words.find((w) => !vocabulary.has(w));
  if (unknown !== undefined)
    return missingResult(unknown, words.length > 1, words.length > 1 ? [31, 32] : [29, 30], rows);
  const cells = solve(words);
  rows.push(
    nodeStep(
      words.length === 1 ? "分派给单词下位词查询。" : "分派给多词交集查询。",
      29,
      words.length === 1 ? 30 : 32,
      idsForWords(new Set(cells)),
    ),
  );
  rows.push(step("对得到的词按 Java 字符串次序排序。", 35, 36, cells));
  rows.push(step("用方括号和逗号拼成响应文本。", 38, 49, cells));
  return output(bracket(cells), rows, cells, markedGraph(idsForWords(new Set(cells))));
}
function parseEdges(text) {
  return list(text, 16).map((token) => {
    const parts = token.split(/\s*(?:->|→|>)\s*/);
    check(parts.length === 2, "有向边请写成「0→1,0→2」。");
    const nums = parts.map((x) => integer(x, "顶点编号"));
    check(
      nums.every((n) => n >= 0 && n <= 99),
      "顶点编号请填 0 至 99。",
    );
    return nums;
  });
}
const mapCells = (adj) => [...adj].map(([id, kids]) => `${id} → ${bracket([...kids])}`);
function graphOperations(v) {
  const adj = new Map(),
    rows = [];
  for (const [a, b] of parseEdges(v.edges)) {
    if (!adj.has(a)) {
      adj.set(a, new Set());
      rows.push(step(`起点 ${a} 尚未注册，提交只创建起点。`, 20, 22, mapCells(adj)));
    } else {
      if (!adj.has(b)) adj.set(b, new Set());
      rows.push(step(`起点已存在，对终点 ${b} 调用 createNode。`, 23, 25, mapCells(adj)));
    }
    adj.get(a).add(b);
    rows.push(step(`把边 ${a} → ${b} 放入邻接集。`, 26, 26, mapCells(adj)));
  }
  const vertex = integer(v.vertex),
    values = [...(adj.get(vertex) ?? [])].sort((a, b) => a - b),
    present = adj.has(vertex);
  rows.push(step(`hasNode(${vertex}) = ${present}，邻居为 ${bracket(values)}。`, 29, 35, mapCells(adj)));
  return output(`hasNode = ${present} · getNeighbors = ${bracket(values)}`, rows, mapCells(adj));
}
export const wordnet = [
  exercise({
    id: "hyponyms",
    title: "沿词义图寻找下位词",
    summary: sample + " 可添加第二个词，观察两个词集相交后的变化。",
    path: reader,
    start: 74,
    end: 115,
    fields: [firstWord, secondWord],
    action: "查询下位词",
    run: (v) => hyponyms(v),
  }),
  exercise({
    id: "common-hyponyms",
    title: "多个查询词的交集",
    summary: sample + " retainAll 按单词求交。试试 animal,machine，两个不同编号都含有 crane。",
    path: reader,
    start: 74,
    end: 116,
    fields: [wordsField],
    action: "求共同下位词",
    run: (v) => hyponyms(v, true),
  }),
  exercise({
    id: "graph-dfs",
    title: "深度优先遍历",
    summary: sample + " 遍历包含起点，遇到已访问顶点便跳过。",
    path: graphPath,
    start: 38,
    end: 46,
    fields: [select("node", "起点编号", nodeCells, nodeCells[0])],
    action: "沿有向边遍历",
    run(v) {
      const id = integer(v.node.split(" · ")[0]),
        rows = [];
      const visit = (vertex, seen) => {
        seen.add(vertex);
        rows.push(nodeStep(`访问 ${vertex}（${synsets[vertex][0]}），加入结果集。`, 38, 39, [vertex]));
        for (const next of children(vertex)) {
          if (!seen.has(next)) {
            rows.push(nodeStep(`沿 ${vertex} → ${next} 递归。`, 41, 43, [vertex, next]));
            visit(next, seen);
          } else rows.push(nodeStep(`${next} 已访问，跳过。`, 41, 42, [vertex, next]));
        }
      };
      const seen = new Set();
      visit(id, seen);
      return output(bracket([...seen]), rows, [...seen].map(String), markedGraph([...seen]));
    },
  }),
  exercise({
    id: "graph-edges",
    title: "建立邻接表并检查邻居",
    status: "partial",
    summary:
      "初值是课程 TestGraph 的三条边。新建起点与新建终点位于同一个 if/else，单条边的终点可能只出现在邻接集中。",
    path: graphPath,
    start: 11,
    end: 36,
    fields: [field("edges", "有向边", "0→1,0→2,1→3"), number("vertex", "检查的顶点", 0, 0, 99)],
    action: "建立邻接表",
    run: graphOperations,
  }),
  exercise({
    id: "wordnet-index",
    title: "建立同义词双向索引",
    summary:
      sample +
      " 输入与 synsets 文件一样，每行先写 ID，再写以空格分隔的同义词。可让同一词出现在两个词义中。",
    path: reader,
    start: 43,
    end: 72,
    fields: [
      field("rows", "每行 ID,同义词", "7,crane\n8,machine\n9,crane lifting_crane", "textarea"),
      field("word", "查看哪个词", "crane"),
    ],
    action: "建立索引",
    run(v) {
      const rows = [],
        wordToId = new Map(),
        idToWords = new Map(),
        lines = String(v.rows).trim() ? String(v.rows).trim().split(/\n/) : [];
      check(lines.length <= 16, "同义词示例最多 16 行。");
      for (const line of lines) {
        const parts = line.split(",");
        check(parts[0]?.trim() && parts[1]?.trim(), "每行需要「ID,词 词」。");
        const id = integer(parts[0], "词义 ID"),
          words = parts[1].trim().split(/\s+/);
        check(words.length <= 12, "每行请用至多 12 个同义词。");
        for (const w of words) {
          if (!wordToId.has(w)) wordToId.set(w, new Set());
          wordToId.get(w).add(id);
        }
        idToWords.set(id, new Set(words));
        rows.push(
          step(
            `将 ${words.join("、")} 指向词义 ${id}。`,
            56,
            69,
            [...idToWords].map(([i, ws]) => i + " · " + [...ws].join(", ")),
          ),
        );
      }
      const word = String(v.word).trim(),
        ids = [...(wordToId.get(word) ?? [])];
      if (!rows.length) rows.push(step("输入为空，索引中没有词。", 50, 52));
      return output(word + " → " + bracket(ids), rows, ids.map(String));
    },
  }),
  exercise({
    id: "wordnet-edges",
    title: "读取下位关系文件",
    summary: "每行第一个编号是父词义，后续编号产生从父到子的有向边。这一小段输入可直接修改。",
    path: reader,
    start: 27,
    end: 41,
    fields: [field("rows", "每行 父ID,子ID,子ID", "0,1,2\n1,4,7", "textarea")],
    action: "读入有向边",
    run(v) {
      const lines = String(v.rows).trim() ? String(v.rows).trim().split("\n") : [],
        result = new Set(),
        steps = [];
      check(lines.length <= 10, "示例最多 10 行。");
      for (const line of lines) {
        const ids = list(line, 10).map((x) => integer(x, "词义编号"));
        check(ids.length > 0, "每行至少需要父词义编号。");
        steps.push(step(`取得父词义 ${ids[0]}。`, 31, 34, [...result]));
        for (const child of ids.slice(1)) {
          result.add(ids[0] + " → " + child);
          steps.push(step(`加入有向边 ${ids[0]} → ${child}。`, 36, 38, [...result]));
        }
      }
      if (!steps.length) steps.push(step("文件为空，邻接表保持为空。", 29, 31));
      return output(bracket([...result]), steps, [...result]);
    },
  }),
  exercise({
    id: "wordnet-handler",
    title: "生成有序查询响应",
    summary: sample + " 单词与多词请求分别交给不同的方法，最终按字母顺序输出去重结果。",
    path: base + "HyponymsHandler.java",
    start: 20,
    end: 50,
    fields: [wordsField],
    action: "生成查询响应",
    run: (v) => handler(v, false),
  }),
];

export const rankItems = [
  exercise({
    id: "rank-example",
    title: "前 k 名的课程断言",
    status: "course",
    summary:
      "TestOneWordKNot0Hyponyms 给出 CS61A、2010–2020、k=4 的预期词表。这里逐步揭开测试目标，排名功能仍待补。",
    path: "proj2c/tests/TestOneWordKNot0Hyponyms.java",
    start: 17,
    end: 26,
    fields: [number("reveal", "展开几个预期词", 4, 1, 4)],
    action: "展开测试预期",
    run(v) {
      const count = integer(v.reveal),
        all = ["CS170", "CS61A", "CS61B", "CS61C"],
        rows = [
          step("构造 CS61A、2010–2020、k=4 的下位词查询。", 21, 23, ["CS61A", "2010–2020", "k = 4"]),
        ];
      for (let i = 0; i < count; i++)
        rows.push(step(`读取测试预期的第 ${i + 1} 项 ${all[i]}。`, 25, 26, all.slice(0, i + 1), [i]));
      return output("课程预期 " + bracket(all.slice(0, count)), rows, all.slice(0, count));
    },
  }),
  exercise({
    id: "handler-parameters",
    title: "处理器实际读取了什么",
    status: "partial",
    summary: sample + " Project 2C 沿用 2B 的处理器，目前只读取 words。修改 k 和年份可核对返回的内容。",
    path: "proj2c/src/main/HyponymsHandler.java",
    start: 20,
    end: 50,
    related: { assignment: "proj2b", exercise: "wordnet-handler", label: "Project 2B 的查询处理器" },
    fields: [
      { ...wordsField, value: "bird" },
      number("startYear", "起始年份", 2010, 0, 9999),
      number("endYear", "结束年份", 2020, 0, 9999),
      number("k", "取前 k 项", 4, 0, 100),
    ],
    action: "检查查询参数",
    run: (v) => handler(v, true),
  }),
  exercise({
    id: "rank-implementation",
    title: "按年份词频排名",
    status: "todo",
    summary: "本阶段 handle 取得下位词后直接按字母排序。查询年份、词频累计与前 k 项筛选仍待接入。",
    path: "proj2c/src/main/HyponymsHandler.java",
    start: 20,
    end: 36,
  }),
  exercise({
    id: "ancestors-example",
    title: "共同上位词的课程断言",
    status: "course",
    summary: "课程测试要求查询 adjustment 的上位词。可以展开断言的词表；处理器尚未分派 ANCESTORS 查询。",
    path: "proj2c/tests/TestCommonAncestors.java",
    start: 23,
    end: 31,
    fields: [number("reveal", "展开几个预期词", 8, 1, 8)],
    action: "展开上位词断言",
    run(v) {
      const all = [
        "adjustment",
        "alteration",
        "event",
        "happening",
        "modification",
        "natural_event",
        "occurrence",
        "occurrent",
      ].slice(0, integer(v.reveal));
      return output(
        "课程预期 " + bracket(all),
        [
          step("选择 ANCESTORS 查询类型。", 26, 28, ["adjustment", "2000–2020", "k = 0"]),
          step("查看测试中的预期集合。", 30, 31, all),
        ],
        all,
      );
    },
  }),
  exercise({
    id: "ancestor-implementation",
    title: "上位词查询的分派",
    status: "todo",
    summary: "当前处理器按词的数量分派查询，源码中只有下位词路径。上位词遍历仍待实现。",
    path: "proj2c/src/main/HyponymsHandler.java",
    start: 20,
    end: 33,
  }),
  exercise({
    id: "grader",
    title: "评分入口的占位方法",
    status: "todo",
    summary:
      "AutograderBuddy.getHyponymsHandler 一被调用就抛出 RuntimeException，课程排名断言会在取得处理器之前停止。",
    path: "proj2c/src/main/AutograderBuddy.java",
    start: 8,
    end: 13,
  }),
  exercise({
    id: "server-wiring",
    title: "服务器注册的处理器",
    status: "partial",
    summary: "Main 当前注册了课程提供的两个 DummyHistory 处理器，词图处理器仍待接入此入口。",
    path: "proj2c/src/main/Main.java",
    start: 19,
    end: 25,
  }),
];
