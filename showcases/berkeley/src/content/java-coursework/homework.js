import {
  choice,
  field,
  integer,
  integers,
  InputError,
  mapCells,
  number,
  otherSource,
  output,
  shortText,
  site,
  source,
  step,
  task,
  tokens,
} from "./common.js";

const syntax = "hw0a/src/";
const java = "hw0b/src/JavaExercises.java";
const lists = "hw0b/src/ListExercises.java";
const maps = "hw0b/src/MapExercises.java";
const dessert = "hw0b/src/Dessert.java";
const grid = "hw2/src/Percolation.java";
const stats = "hw2/src/PercolationStats.java";
const gridTests = "hw2/tests/PercolationTest.java";
const online = site(
  "Berkeley 的 HW0A 题单",
  "https://sp24.datastructur.es/homeworks/hw0/hw0a/#exercises",
);
const promptRepo = "Berkeley-CS61B/skeleton-sp25";
const promptRevision = "209b8601aaad8646440d5814e8acb46dddd5b27e";
const authorReadme = site(
  "作者仓库说明",
  "https://github.com/SZUtwistzz/UCB_cs61b/blob/7a797bfd37d66d48a11e62ddf758784ff136193b/README.md",
);

function stringExercise(id, title, filename, indexMode) {
  const summary = indexMode
    ? "从左到右读字符，每读一个就追加它距离右端的下标。"
    : "每次读取一个 Java char，并把它连续追加两次。";
  return task(
    id,
    title,
    "ready",
    [syntax + filename, 9, 16],
    summary,
    [field("word", "字符串 s", "ab")],
    ({ word }) => {
      const chars = shortText(word).split("");
      let result = "";
      const steps = [step(9, 10, "输出字符串初始化为空。", chars)];
      chars.forEach((ch, i) => {
        const addition = indexMode ? chars.length - 1 - i : ch;
        result += ch;
        steps.push(step(11, 12, "读取 s[" + i + "]，输出变为「" + result + "」。", chars, [i]));
        result += addition;
        steps.push(step(13, 13, "再追加「" + addition + "」，得到「" + result + "」。", chars, [i]));
      });
      steps.push(step(15, 15, indexMode ? "打印拼好的字符串。" : "返回拼好的字符串。", chars));
      return output(result, steps, chars);
    },
  );
}

function predictionProblem(id, title, file, first, last, summary, fields, simulate) {
  const path = syntax + file;
  return task(
    id,
    title,
    "course",
    [path, first, last],
    summary + " 题面取自 Berkeley 2025 春课程骨架，作者仓库未收录作答。",
    fields,
    simulate,
    {
      sourceRepo: promptRepo,
      revision: promptRevision,
      sourceLabel: "查看课程题面",
      action: "核对预测",
      related: [
        site(
          "课程原题（2025 春）",
          "https://github.com/" +
            promptRepo +
            "/blob/" +
            promptRevision +
            "/" +
            path +
            "#L" +
            first +
            "-L" +
            last,
        ),
        online,
        authorReadme,
      ],
    },
  );
}

function checkedPrediction(guess, answer, description) {
  const normalize = (value) =>
    String(value ?? "")
      .trim()
      .replace(/\s+/g, " ");
  const prediction = normalize(guess);
  if (!prediction) return description;
  return (
    (prediction === normalize(answer) ? "预测正确。" : "再看一次，实际结果如下。") + "\n" + description
  );
}

// Each instruction is either a call to another method or the text printed by its println.
const methodBodies = {
  main: [
    [24, "method1"],
    [25, "method3"],
    [26, "method2"],
    [27, "method3"],
  ],
  method1: [[11, 1]],
  method2: [
    [14, "method1"],
    [15, 2],
  ],
  method3: [
    [18, "method2"],
    [19, 3],
    [20, "method1"],
  ],
};

function predictCalls({ entry, prediction }) {
  if (!Object.hasOwn(methodBodies, entry)) throw new InputError("请选择一个课程方法。");
  const printed = [],
    steps = [];
  function visit(method, stack) {
    for (const [line, instruction] of methodBodies[method]) {
      if (typeof instruction === "string") {
        const next = [...stack, instruction];
        steps.push(step(line, line, method + " 调用 " + instruction + "。", next, [next.length - 1]));
        visit(instruction, next);
      } else {
        const row = "I am method " + instruction + ".";
        printed.push(row);
        steps.push(
          step(line, line, "第 " + printed.length + " 行打印「" + row + "」。", stack, [
            stack.length - 1,
          ]),
        );
      }
    }
  }
  visit(entry, [entry]);
  const result = "共打印 " + printed.length + " 行。\n" + printed.join("\n");
  return output(checkedPrediction(prediction, printed.length, result), steps, printed);
}

function predictLoop({ iteration, prediction }) {
  const target = integer(iteration, 1, 6);
  let total = 25;
  const printed = [],
    steps = [step(11, 11, "把 total 初始化为 25。", ["total = 25"])];
  for (let number = 1; number <= target; number++) {
    const bound = Math.trunc(total / 2);
    const continues = number <= bound;
    const state = ["number = " + number, "total = " + total, "上界 = " + bound];
    steps.push(
      step(
        12,
        12,
        "本轮检验 " + number + " ≤ " + bound + "，" + (continues ? "进入循环体。" : "循环结束。"),
        state,
        [0, 2],
      ),
    );
    if (!continues) {
      return output(
        checkedPrediction(prediction, "没有输出", "第 " + target + " 轮没有输出。"),
        steps,
        printed,
      );
    }
    total -= number;
    steps.push(
      step(
        13,
        13,
        "从 total 中减去 " + number + "，得到 " + total + "。",
        ["number = " + number, "total = " + total],
        [1],
      ),
    );
    printed.push(total + " " + number);
    steps.push(step(14, 14, "本轮打印「" + printed.at(-1) + "」。", printed, [printed.length - 1]));
  }
  const row = printed.at(-1);
  return output(
    checkedPrediction(prediction, row, "第 " + target + " 轮打印「" + row + "」。"),
    steps,
    printed,
  );
}

const mysteryCalls = {
  "(3, 20)": [3, 20, 23],
  "(4, 5)": [4, 5, 24],
  "(5, 5)": [5, 5, 25],
  "(6, 10)": [6, 10, 26],
};

function predictBranches({ call, prediction }) {
  if (!Object.hasOwn(mysteryCalls, call)) throw new InputError("请选择 main 中的一次调用。");
  const [x, originalY, line] = mysteryCalls[call];
  let y = originalY,
    z = 4;
  const state = () => ["x = " + x, "y = " + y, "z = " + z];
  const steps = [
    step(line, line, "main 调用 ifElseMystery1" + call + "。", ["x = " + x, "y = " + y]),
    step(9, 9, "初始化局部变量 z = 4。", state(), [2]),
    step(10, 10, "比较 4 ≤ " + x + "，结果为" + (z <= x ? "真。" : "假。"), state(), [0, 2]),
  ];
  if (z <= x) {
    z = x + 1;
    steps.push(step(11, 11, "执行 z = x + 1，得到 " + z + "。", state(), [2]));
  } else {
    z += 9;
    steps.push(step(13, 13, "执行 z = z + 9，得到 " + z + "。", state(), [2]));
  }
  steps.push(
    step(15, 15, "比较 " + z + " ≤ " + y + "，结果为" + (z <= y ? "真。" : "假。"), state(), [1, 2]),
  );
  if (z <= y) {
    y++;
    steps.push(step(16, 16, "把 y 增加到 " + y + "。", state(), [1]));
  }
  const row = z + " " + y;
  steps.push(step(18, 18, "先打印 z，再打印 y。", [row], [0]));
  return output(checkedPrediction(prediction, row, "这次调用打印「" + row + "」。"), steps, [row]);
}

export const hw0a = [
  task(
    "star-triangle",
    "五行星号三角形",
    "ready",
    [syntax + "starTriangle.java", 5, 13],
    "外层循环固定执行五次。跟着内层循环观察一行如何从空串长成一串星号。",
    [],
    () => {
      const rows = [];
      const steps = [];
      for (let i = 0; i < 5; i++) {
        let row = "";
        steps.push(step(6, 7, "第 " + (i + 1) + " 行，将 message 清空。", [...rows, "∅"], [i]));
        for (let j = 0; j <= i; j++) {
          row += "*";
          steps.push(step(8, 9, "j = " + j + "，追加一颗星。", [...rows, row], [i]));
        }
        rows.push(row);
        steps.push(step(11, 11, "打印第 " + (i + 1) + " 行「" + row + "」，换行。", rows, [i]));
      }
      return output(rows.join("\n"), steps, rows);
    },
    { initialSource: { lines: [8, 11] } },
  ),
  task(
    "quadrant",
    "坐标所在的象限",
    "debug",
    [syntax + "quadrant.java", 10, 26],
    "改变两个坐标的符号。课程题意要求坐标轴上的点返回 0，这份实现只单独识别原点。",
    [number("x", "横坐标 x", -2), number("y", "纵坐标 y", 3)],
    (v) => {
      const x = integer(v.x),
        y = integer(v.y);
      const branches = [
        [x === 0 && y === 0, 11, 0, "x 和 y 均为零"],
        [x > 0 && y > 0, 14, 1, "x 和 y 均为正"],
        [x < 0 && y > 0, 17, 2, "x 为负，y 为正"],
        [x < 0 && y < 0, 20, 3, "x 和 y 均为负"],
        [true, 23, 4, "进入最后一个 else"],
      ];
      const cells = ["x = " + x, "y = " + y];
      const steps = [];
      for (const [matches, line, answer, label] of branches) {
        steps.push(
          step(
            line,
            matches ? line + 1 : line,
            label + (matches ? "，返回 " + answer + "。" : "？否。"),
            cells,
          ),
        );
        if (matches) return output(answer, steps, cells);
      }
    },
    { related: [online] },
  ),
  stringExercise("stutter", "字符重复两次", "stutter.java", false),
  stringExercise("print-indexed", "字符与倒序下标", "printIndexed.java", true),
  predictionProblem(
    "confusing",
    "Confusing · 方法调用顺序",
    "Confusing.java",
    8,
    29,
    "从 main 或一个子方法开始，先猜会打印几行，再沿调用顺序逐行核对。",
    [
      choice("entry", "从哪个方法开始", "main", Object.keys(methodBodies)),
      field("prediction", "预测打印行数（可留空）", ""),
    ],
    predictCalls,
  ),
  predictionProblem(
    "number-total",
    "numberTotal · 循环输出",
    "NumberTotal.java",
    8,
    17,
    "每轮都用当前 total 重新计算循环上界。选择第几轮，预测打印的两个数字；已退出循环时填「没有输出」。",
    [number("iteration", "观察第几轮", 1, 1, 6), field("prediction", "预测这一轮的输出（可留空）", "")],
    predictLoop,
  ),
  predictionProblem(
    "if-else-mystery",
    "ifElseMystery1 · 条件分支",
    "IfElseMystery1.java",
    7,
    28,
    "从 main 的四次调用中选一次，预测两个分支执行完后打印的 z 和 y。",
    [
      choice("call", "调用参数 (x, y)", "(3, 20)", Object.keys(mysteryCalls)),
      field("prediction", "预测输出，数字用空格隔开（可留空）", ""),
    ],
    predictBranches,
  ),
];

function listResult(items, steps, line) {
  steps.push(step(line, line, "返回列表 [" + items.join(", ") + "]。", items));
  return output("[" + items.join(", ") + "]", steps, items);
}

function outOfBounds(index, length, steps, line) {
  const message = "IndexOutOfBoundsException，访问下标 " + index + "，列表长度为 " + length + "。";
  steps.push(step(line, line, message));
  return output(message, steps);
}

export const hw0b = [
  task(
    "count-words",
    "统计每个词出现的次数",
    "ready",
    [maps, 34, 45],
    "输入用空格或逗号分隔的词。查看首次插入和再次出现时，键对应的计数怎样改变。",
    [field("words", "单词序列", "map, map, tree")],
    ({ words }) => {
      const counts = new Map();
      const steps = [step(34, 36, "创建空映射。", [])];
      for (const word of tokens(words)) {
        const old = counts.get(word) ?? 0;
        counts.set(word, old + 1);
        const cells = mapCells(counts);
        const index = [...counts.keys()].indexOf(word);
        steps.push(
          step(
            old ? 38 : 40,
            old ? 39 : 41,
            "读到「" + word + "」，" + (old ? old + " + 1 = " + (old + 1) : "第一次出现，写入 1") + "。",
            cells,
            [index],
          ),
        );
      }
      const cells = mapCells(counts);
      steps.push(step(44, 44, "返回包含 " + counts.size + " 个键的 HashMap。", cells));
      return output(cells.join("，") || "{}", steps, cells);
    },
    { initialSource: { lines: [38, 41] } },
  ),
  task(
    "make-dice",
    "创建六面骰子的数组",
    "ready",
    [java, 6, 12],
    "makeDice() 无需参数。选一个下标读取它返回的固定数组。",
    [number("index", "查看下标", 3, 0, 5)],
    (v) => {
      const index = integer(v.index, 0, 5),
        dice = [1, 2, 3, 4, 5, 6];
      return output(
        "dice[" + index + "] = " + dice[index],
        [
          step(9, 9, "按顺序初始化六个整数。", dice),
          step(11, 11, "返回数组，选中的位置存有 " + dice[index] + "。", dice, [index]),
        ],
        dice,
      );
    },
  ),
  task(
    "take-order",
    "按顾客姓名返回菜单",
    "ready",
    [java, 18, 30],
    "Ergun 和 Erik 各有四项固定菜单。其他写法会得到长度为 3 的 String 数组。",
    [field("customer", "顾客姓名", "Ergun")],
    ({ customer }) => {
      const menu =
        customer === "Ergun"
          ? ["beyti", "pizza", "hamburger", "tea"]
          : customer === "Erik"
            ? ["sushi", "pasta", "avocado", "coffee"]
            : ["null", "null", "null"];
      const line = customer === "Ergun" ? 20 : customer === "Erik" ? 23 : 26;
      return output(
        "[" + menu.join(", ") + "]",
        [
          step(18, 20, "用 equals 比较姓名「" + customer + "」。"),
          step(
            line,
            line + 2,
            line === 26 ? "新建三个引用槽位，默认值均为 null。" : "匹配该顾客，返回四项菜单。",
            menu,
          ),
        ],
        menu,
      );
    },
  ),
  task(
    "min-max",
    "扫描数组求极差",
    "ready",
    [java, 32, 43],
    "从第一项初始化最小值和最大值，读完整个数组后计算它们的差。",
    [field("numbers", "整数数组", "3, -2, 8, 1")],
    (v) => {
      const nums = integers(v.numbers);
      if (!nums.length)
        return output("ArrayIndexOutOfBoundsException，空数组没有第 0 项。", [
          step(36, 36, "初始化 min 时访问 array[0]。"),
        ]);
      let min = nums[0],
        max = min;
      const steps = [step(36, 37, "min 和 max 都从 " + min + " 开始。", nums, [0])];
      nums.forEach((n, i) => {
        min = Math.min(min, n);
        max = Math.max(max, n);
        steps.push(
          step(38, 40, "读取 " + n + "，当前 min = " + min + "，max = " + max + "。", nums, [i]),
        );
      });
      const difference = (max - min) | 0;
      steps.push(step(42, 42, "按 Java int 计算 " + max + " − (" + min + ") = " + difference + "。"));
      return output(difference, steps, nums);
    },
  ),
  task(
    "hailstone",
    "递归生成冰雹序列",
    "ready",
    [java, 53, 71],
    "偶数减半，奇数变成 3n + 1。每一层都向同一张列表追加当前数。",
    [number("n", "起始正整数", 20, 1, 10000)],
    (v) => {
      let n = integer(v.n, 1, 10000);
      const values = [],
        steps = [step(53, 54, "创建空列表，调用 hailstoneHelper(" + n + ", list)。", [])];
      while (n !== 1) {
        const even = n % 2 === 0;
        values.push(n);
        const next = even ? n / 2 : 3 * n + 1;
        steps.push(
          step(
            even ? 63 : 67,
            even ? 66 : 70,
            "追加 " + n + "，" + (even ? "除以 2" : "乘 3 加 1") + "，下一层处理 " + next + "。",
            values,
            [values.length - 1],
          ),
        );
        n = next;
      }
      values.push(1);
      steps.push(step(59, 61, "遇到 1，追加最后一项并返回列表。", values, [values.length - 1]));
      return output(values.join(" → "), steps, values);
    },
  ),
  task(
    "sum",
    "累加整数列表",
    "ready",
    [lists, 6, 14],
    "从 0 开始逐项相加，空列表直接返回 0。",
    [field("numbers", "整数列表", "1, 2, 3, 4")],
    (v) => {
      const nums = integers(v.numbers);
      let sum = 0;
      const steps = [step(9, 9, "res = 0。", nums)];
      nums.forEach((n, i) => {
        const old = sum;
        sum = (sum + n) | 0;
        steps.push(step(10, 11, old + " + (" + n + ") = " + sum + "。", nums, [i]));
      });
      steps.push(step(13, 13, "返回 " + sum + "。", nums));
      return output(sum, steps, nums);
    },
  ),
  task(
    "evens",
    "筛选偶数时的下标错误",
    "debug",
    [lists, 16, 26],
    "增强 for 循环把元素赋给 i，下一行却读取 L.get(i)。换一组数，可以观察它选中哪项或在哪里越界。",
    [field("numbers", "整数列表", "1, 2, 3, 4, 5, 6")],
    (v) => {
      const nums = integers(v.numbers),
        found = [];
      const steps = [step(17, 19, "创建结果列表。", nums)];
      for (const i of nums) {
        if (i < 0 || i >= nums.length) return outOfBounds(i, nums.length, steps, 21);
        const n = nums[i];
        if (n % 2 === 0) found.push(n);
        steps.push(
          step(
            20,
            n % 2 === 0 ? 22 : 21,
            "元素 " + i + " 被当作下标，读到 " + n + "。结果为 [" + found + "]。",
            nums,
            [i],
          ),
        );
      }
      return listResult(found, steps, 25);
    },
  ),
  task(
    "common",
    "两个列表的共同项与越界",
    "debug",
    [lists, 28, 40],
    "两个循环变量都被用来取下标。示例限定元素在 Java 保证缓存的 Integer 范围 −128 至 127，以便重现源码的引用比较。",
    [field("first", "第一个整数列表", "1, 2, 3"), field("second", "第二个整数列表", "0, 1, 2")],
    (v) => {
      const a = integers(v.first, 12),
        b = integers(v.second, 12),
        found = [];
      if ([...a, ...b].some((n) => n < -128 || n > 127))
        throw new InputError("本例请使用 −128 到 127 的元素。");
      const steps = [step(29, 31, "创建空的共同项列表。")];
      for (const i of a)
        for (const j of b) {
          if (i < 0 || i >= a.length) return outOfBounds(i, a.length, steps, 34);
          if (j < 0 || j >= b.length) return outOfBounds(j, b.length, steps, 34);
          const same = a[i] === b[j];
          if (same) found.push(a[i]);
          steps.push(
            step(
              32,
              same ? 35 : 34,
              "比较 L1[" +
                i +
                "] = " +
                a[i] +
                " 和 L2[" +
                j +
                "] = " +
                b[j] +
                (same ? "，追加共同项。" : "，继续。"),
              found,
            ),
          );
        }
      return listResult(found, steps, 39);
    },
  ),
  task(
    "count-char",
    "在单词列表中逐字符计数",
    "ready",
    [lists, 43, 55],
    "外层选中一个词，内层逐个比较 charAt(j)，大小写会影响结果。",
    [field("words", "单词序列", "hello, world, welcome"), field("char", "目标字符", "o")],
    (v) => {
      if (v.char.length !== 1) throw new InputError("请输入一个 Java char，例如 o 或 山。");
      const words = tokens(v.words, 20);
      if (words.join("").length > 128) throw new InputError("请让所有单词合计不超过 128 个字符。");
      let count = 0;
      const steps = [step(44, 46, "cnt = 0。", words)];
      words.forEach((w, i) => {
        for (let j = 0; j < w.length; j++) {
          const matches = w[j] === v.char;
          if (matches) count++;
          steps.push(
            step(
              47,
              matches ? 50 : 49,
              w + "[" + j + "] = " + w[j] + "，当前共 " + count + " 次。",
              words,
              [i],
            ),
          );
        }
      });
      steps.push(step(54, 54, "返回出现次数 " + count + "。"));
      return output(count, steps, words);
    },
  ),
  task(
    "letter-to-num",
    "将字母映射到编号",
    "ready",
    [maps, 11, 19],
    "方法依次插入 a 到 z。选一个字符，在返回的映射中查找它。",
    [field("letter", "查看字母", "c")],
    ({ letter }) => {
      const map = new Map(),
        steps = [step(13, 13, "创建空的 HashMap。")];
      for (let i = 0; i < 26; i++) {
        const ch = String.fromCharCode(97 + i);
        map.set(ch, i + 1);
        steps.push(
          step(14, 16, "i = " + i + "，写入 " + ch + " → " + (i + 1) + "。", mapCells(map), [i]),
        );
      }
      const result = map.get(letter) ?? "null";
      steps.push(
        step(18, 18, "返回 26 项映射，查「" + letter + "」得到 " + result + "。", mapCells(map)),
      );
      return output(result, steps, mapCells(map));
    },
  ),
  task(
    "squares",
    "把整数映射到平方",
    "ready",
    [maps, 24, 31],
    "每个整数作为键，同一个键再次出现时会覆盖原值。乘法使用 Java int。",
    [field("numbers", "整数列表", "1, 3, 6, 7")],
    (v) => {
      const map = new Map(),
        steps = [step(24, 26, "创建空的 HashMap。")];
      for (const n of integers(v.numbers)) {
        const value = Math.imul(n, n);
        map.set(n, value);
        steps.push(
          step(27, 28, "put(" + n + ", " + value + ")，现有 " + map.size + " 个键。", mapCells(map), [
            [...map.keys()].indexOf(n),
          ]),
        );
      }
      const cells = mapCells(map);
      steps.push(step(30, 30, "返回平方映射。", cells));
      return output(cells.join("，") || "{}", steps, cells);
    },
  ),
  task(
    "dessert",
    "构造甜点与共享计数",
    "ready",
    [dessert, 1, 14],
    "每行创建一个口味、价格独立的对象。最后重印先前的对象，就能看到类变量 numDesserts 已随所有对象一起增长。",
    [
      field("pairs", "每行输入「口味 价格」", "1 2\n3 4", "textarea"),
      number("index", "最后重印的对象下标", 0, 0, 15),
    ],
    (v) => {
      const rows = v.pairs.trim().split(/\n/),
        objects = [],
        steps = [];
      if (rows.length > 16) throw new InputError("本例最多创建 16 个对象。");
      rows.forEach((row, i) => {
        const pair = integers(row, 2);
        if (pair.length !== 2) throw new InputError("每行请输入口味和价格两个整数。");
        objects.push(pair);
        const cells = objects.map((p, index) => "#" + index + " (" + p.join(", ") + ")");
        steps.push(
          step(6, 9, "构造 #" + i + "，numDesserts 由 " + i + " 增到 " + (i + 1) + "。", cells, [i]),
        );
        steps.push(
          step(12, 13, "刚建好时打印 " + pair.join(" ") + " " + objects.length + "。", cells, [i]),
        );
      });
      const index = integer(v.index, 0, objects.length - 1);
      const result = objects[index].join(" ") + " " + objects.length;
      steps.push(step(12, 13, "再次打印 #" + index + "，此刻读到共享计数 " + objects.length + "。"));
      return output(result, steps);
    },
  ),
  task(
    "dessert-main",
    "Dessert.main 的输出",
    "ready",
    [dessert, 16, 18],
    "独立运行 main，读取这次调用的标准输出。",
    [],
    () =>
      output("I love dessert!", [
        step(16, 17, "println 将固定字符串写到标准输出。", ["I love dessert!"]),
      ]),
  ),
];

const gridStub = source("网格核心的当前实现", grid, 5, 32);
const oneTest = source("课程 1 × 1 测试", gridTests, 69, 79);

export const hw2 = [
  task(
    "one-cell",
    "一格网格会渗流吗？",
    "course",
    [gridTests, 69, 79],
    "切换唯一格子的状态。课程在 open(0, 0) 后断言该格充满且网格渗流，当前提交中的 open 方法仍为空。",
    [choice("state", "格子 (0, 0)", "打开", ["封闭", "打开"])],
    ({ state }) => {
      const open = state === "打开";
      const steps = [step(70, 72, "构建 1 × 1 网格。", ["封闭"], [0])];
      if (open) {
        steps.push(step(73, 75, "课程调用 open(0, 0)，期望同一格连接顶边和底边。", ["FULL"], [0]));
        steps.push(step(77, 78, "课程断言 percolates() 为 true。", ["预期 true"], [0]));
        steps.push(otherSource(grid, 11, 13, "转到当前提交的 open 方法，方法体只有 TODO。"));
        steps.push(
          otherSource(
            grid,
            30,
            32,
            "读取当前返回语句，与课程期望核对。",
            ["预期 true", "源码 false"],
            [0, 1],
          ),
        );
      } else steps.push(step(71, 72, "停在 open 调用前。单格封闭，尚无贯通路径。", ["封闭"], [0]));
      return output(
        open ? "课程期望 true，当前占位返回 false。" : "打开前预期 false，当前占位也返回 false。",
        steps,
        [open ? "FULL（预期）" : "封闭"],
      );
    },
    { initialSource: { lines: [73, 78] }, related: [gridStub] },
  ),
  task(
    "five-cell-test",
    "对照 5 × 5 网格的断言",
    "course",
    [gridTests, 43, 67],
    "课程开放六个格子。其中四个与顶边连通，靠近底边的两个格子仍是 OPEN。选一格读取测试预期。",
    [number("row", "行（从顶部起）", 3, 0, 4), number("col", "列", 1, 0, 4)],
    (v) => {
      const row = integer(v.row, 0, 4),
        col = integer(v.col, 0, 4),
        index = row * 5 + col;
      const expected = [
        "CLOSED",
        "FULL",
        "CLOSED",
        "CLOSED",
        "CLOSED",
        "FULL",
        "FULL",
        "CLOSED",
        "CLOSED",
        "CLOSED",
        "FULL",
        "CLOSED",
        "CLOSED",
        "CLOSED",
        "CLOSED",
        "CLOSED",
        "OPEN",
        "CLOSED",
        "CLOSED",
        "CLOSED",
        "CLOSED",
        "OPEN",
        "CLOSED",
        "CLOSED",
        "CLOSED",
      ];
      const opened = Array(25).fill("CLOSED"),
        steps = [step(43, 45, "建立 25 个初始封闭格。", opened)];
      for (const [r, c] of [
        [0, 1],
        [2, 0],
        [3, 1],
        [4, 1],
        [1, 0],
        [1, 1],
      ]) {
        opened[r * 5 + c] = "OPEN";
        steps.push(step(62, 64, "课程调用 open(" + r + ", " + c + ")。", opened, [r * 5 + c]));
      }
      steps.push(step(55, 61, "读取期望矩阵第 " + row + " 行第 " + col + " 列。", expected, [index]));
      return output(
        "课程预期 " + expected[index] + "，整张网格 percolates() 为 false。",
        steps,
        expected,
        5,
      );
    },
    { related: [gridStub] },
  ),
  ...[
    ["constructor", "初始化 N × N 网格", 7, 9, "构造器留空，当前类没有格子或连通分量的状态。"],
    ["open", "开放格子 open", 11, 13, "测试调用 open(0, 0) 后期望状态改变，当前方法体留空。"],
    ["is-open", "判断格子是否开放", 15, 18, "isOpen 在此版本固定返回 false，即使此前已经调用 open。"],
    [
      "is-full",
      "判断格子是否连到顶边",
      20,
      23,
      "isFull 固定返回 false。课程测试用 FULL 表示已开放且连通顶边的格子。",
    ],
    [
      "count-open",
      "统计开放格数",
      25,
      28,
      "numberOfOpenSites 固定返回 0。在 1 × 1 网格开放唯一格后，题意要求计数为 1。",
    ],
    [
      "percolates",
      "判断上下是否贯通",
      30,
      33,
      "课程的单格用例预期 true，percolates 当前固定返回 false。",
    ],
  ].map(([id, title, start, end, summary]) =>
    task(id, title, "todo", [grid, start, end], summary, [], undefined, { related: [oneTest] }),
  ),
  task(
    "stats-loop",
    "渗流统计的停止条件",
    "course",
    [stats, 9, 26],
    "统计驱动程序反复随机开格，直到 percolates() 为真。当前核心始终返回 false，因而无法产出一次试验的阈值。",
    [number("n", "边长 N", 1, -100, 100), number("trials", "试验次数 T", 2, -100, 100)],
    (v) => {
      const n = integer(v.n, -100, 100),
        t = integer(v.trials, -100, 100);
      if (n <= 0 || t <= 0)
        return output("IllegalArgumentException，N 与 T 都必须大于 0。", [
          step(9, 11, "检查构造参数，抛出异常。"),
        ]);
      return output("第 1 次试验停在 while 循环，无法计算均值。", [
        step(13, 16, "为 " + t + " 次试验分配数组，创建 " + n + " × " + n + " 网格。"),
        step(17, 20, "percolates() 返回 false，进入循环。open 对网格没有修改。"),
        step(17, 17, "回到同一判断，条件仍为真，试验无法结束。"),
      ]);
    },
    { related: [gridStub] },
  ),
  task(
    "confidence",
    "根据给定阈值读统计公式",
    "course",
    [stats, 24, 43],
    "手工给出几次试验的阈值，单独查看课程公式。这些输入来自示例，当前网格无法自行产生阈值。",
    [field("ratios", "给定的阈值", "0.5, 0.75, 0.625")],
    (v) => {
      const values = tokens(v.ratios).map(Number);
      if (!values.length || values.some((n) => !Number.isFinite(n) || n < 0 || n > 1))
        throw new InputError("请输入 0 到 1 之间的一组阈值。");
      const mean = values.reduce((a, b) => a + b, 0) / values.length;
      const dev = Math.sqrt(values.reduce((sum, n) => sum + (n - mean) ** 2, 0) / (values.length - 1));
      const margin = (1.96 * dev) / Math.sqrt(values.length);
      const rounded = (n) => (Number.isNaN(n) ? "NaN" : n.toFixed(4));
      const interval = "[" + rounded(mean - margin) + ", " + rounded(mean + margin) + "]";
      return output(
        "均值 " + rounded(mean) + "，样本标准差 " + rounded(dev) + "，95% 区间 " + interval,
        [
          step(25, 25, "对 " + values.length + " 个给定比例取算术平均。", values),
          step(26, 26, "样本方差使用 T − 1 作分母，标准差为 " + rounded(dev) + "。"),
          step(37, 42, "上下界分别减去和加上 1.96 × s / √T，得到 " + interval + "。"),
        ],
      );
    },
  ),
  task(
    "student-test",
    "编写额外的渗流测试",
    "todo",
    [gridTests, 81, 86],
    "个人测试入口只调用 fail。课程留下 1 × 1、5 × 5 两个样例可供对照。",
    [],
    undefined,
    { related: [oneTest] },
  ),
];
