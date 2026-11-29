import {
  choice,
  field,
  integer,
  InputError,
  javaRandom,
  number,
  output,
  shortText,
  source,
  step,
  task,
} from "./common.js";

const life = "lab09/src/gameoflife/GameOfLife.java";
const block = "lab10/src/tetris/Tetris.java";
const lifeBoard = field(
  "board",
  "旧棋盘，1 为活、0 为空，第一行在顶部",
  "00000\n00100\n01000\n00100\n00000",
  "textarea",
);
const lineBoard = field(
  "board",
  "从上到下输入，每行 10 格，1 为已占用",
  "0001100000\n1111111111\n1111111111",
  "textarea",
);

function readBoard(text, requiredWidth) {
  const rows = String(text)
    .replaceAll("\r", "")
    .trim()
    .split("\n")
    .map((row) => row.trim());
  const width = rows[0].length;
  if (!width || width > 20 || rows.length > 20)
    throw new InputError("请使用 1 至 20 行、1 至 20 列的棋盘。");
  if (requiredWidth && width !== requiredWidth)
    throw new InputError("这个格阵每行需要 " + requiredWidth + " 格。");
  if (rows.some((row) => row.length !== width || !/^[01]+$/.test(row)))
    throw new InputError("每行请用相同数量的 0、1 表示棋盘。");
  return rows.map((row) => row.split(""));
}

function gridStep(first, last, label, board, active) {
  return { ...step(first, last, label, board.flat(), active), columns: board[0].length };
}

function neighbors(board, x, y, visit) {
  const height = board.length,
    width = board[0].length;
  let count = 0;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx,
        ny = y + dy;
      const inside = nx >= 0 && nx < width && ny >= 0 && ny < height;
      const alive = inside && board[height - 1 - ny][nx] === "1";
      if (alive) count++;
      if (visit) visit({ nx, ny, inside, alive, count });
    }
  }
  return count;
}

function neighborTrace(board, x, y) {
  const steps = [],
    width = board[0].length,
    height = board.length,
    index = (height - 1 - y) * width + x;
  const count = neighbors(board, x, y, ({ nx, ny, inside, alive, count }) => {
    const active = inside ? [index, (height - 1 - ny) * width + nx] : [index];
    const text = inside
      ? alive
        ? "读到活细胞，计数变为 " + count
        : "读到空格，计数仍为 " + count
      : "越过边界，跳过";
    steps.push(
      gridStep(
        263,
        inside ? 269 : 267,
        "检查旧盘 (" + nx + ", " + ny + ")，" + text + "。",
        board,
        active,
      ),
    );
  });
  return { count, steps, index };
}

function newCell(old, n) {
  return n === 3 || (old === "1" && n === 2) ? "1" : "0";
}

function nextGeneration(v) {
  let board = readBoard(v.board);
  const width = board[0].length,
    height = board.length,
    generations = integer(v.generations, 1, 8);
  const x = Math.floor(width / 2),
    y = Math.floor(height / 2),
    row = height - 1 - y;
  const steps = [gridStep(235, 238, "保留输入盘，另建一个全空的 nextGen。坐标原点在左下。", board)];
  for (let generation = 1; generation <= generations; generation++) {
    const trace = neighborTrace(board, x, y);
    steps.push(...trace.steps);
    const old = board[row][x],
      center = newCell(old, trace.count);
    const line =
      old === "1" ? (trace.count < 2 ? 275 : trace.count <= 3 ? 276 : 277) : center === "1" ? 280 : 281;
    steps.push(
      gridStep(
        273,
        line,
        "第 " +
          generation +
          " 代，中心 (" +
          x +
          ", " +
          y +
          ") 有 " +
          trace.count +
          " 个活邻居。旧值 " +
          old +
          " 推得新值 " +
          center +
          "。",
        board,
        [trace.index],
      ),
    );
    const next = board.map((cells, r) =>
      cells.map((cell, c) => newCell(cell, neighbors(board, c, height - 1 - r))),
    );
    const changes = [];
    for (let r = 0; r < height; r++)
      for (let c = 0; c < width; c++) {
        if (board[r][c] !== next[r][c]) changes.push(r * width + c);
      }
    steps.push(
      gridStep(244, 247, "每个位置都只读取旧盘，写完 " + width * height + " 个新格。", next, changes),
    );
    steps.push(
      gridStep(
        250,
        251,
        "返回第 " + generation + " 代，" + changes.length + " 个格子改变。",
        next,
        changes,
      ),
    );
    board = next;
  }
  return output(
    "第 " +
      generations +
      " 代有 " +
      board.flat().filter((c) => c === "1").length +
      " 个活细胞，中心格为 " +
      board[row][x] +
      "。",
    steps,
    board.flat(),
    width,
  );
}

function loadBoard({ file }) {
  const lines = String(file).replaceAll("\r", "").split("\n");
  while (lines.length && lines.at(-1) === "") lines.pop();
  const header = (lines[0] ?? "").split(" ");
  while (header.length > 1 && header.at(-1) === "") header.pop();
  const steps = [step(337, 339, "读取给定文件文本，按换行分割。")];
  if (!/^[+-]?\d+$/.test(header[0]) || (header.length > 1 && !/^[+-]?\d+$/.test(header[1]))) {
    return output("NumberFormatException，宽度和高度须用十进制整数表示。", [
      ...steps,
      step(341, 343, "解析尺寸时遇到无效整数。"),
    ]);
  }
  if (header.length < 2)
    return output("ArrayIndexOutOfBoundsException，首行缺少高度。", [
      ...steps,
      step(341, 343, "dim[1] 不存在。"),
    ]);
  const width = Number(header[0]),
    height = Number(header[1]);
  if (width > 2147483647 || width < -2147483648 || height > 2147483647 || height < -2147483648)
    return output("NumberFormatException，尺寸超出了 Java int 的范围。", [
      ...steps,
      step(342, 343, "Integer.parseInt 无法表示该尺寸。"),
    ]);
  if (width < 0 || height < 0)
    return output("NegativeArraySizeException，无法创建负尺寸数组。", [
      ...steps,
      step(345, 345, "使用负尺寸初始化 TempTiles。"),
    ]);
  if (width < 1 || height < 1 || width > 20 || height > 20)
    throw new InputError("演示视窗支持宽和高均为 1 到 20 的文件。");
  const rows = Array.from({ length: height }, () => Array(width).fill("null"));
  steps.push(step(340, 345, "创建 " + width + " × " + height + " 的数组，引用槽位初始为 null。"));
  for (let i = 1; i < lines.length; i++) {
    const y = i - 1,
      line = lines[i],
      row = height - 1 - y;
    for (let x = 0; x < width; x++) {
      if (x >= line.length)
        return output("StringIndexOutOfBoundsException，第 " + (i + 1) + " 行缺少下标 " + x + "。", [
          ...steps,
          step(348, 348, "charAt(" + x + ") 超过本行长度 " + line.length + "。"),
        ]);
      if (y >= height)
        return output("ArrayIndexOutOfBoundsException，文件的棋盘行数大于声明高度。", [
          ...steps,
          step(348, 350, "试图写入 y = " + y + "，声明高度为 " + height + "。"),
        ]);
      rows[row][x] = line.charCodeAt(x) === 1 ? "1" : "0";
    }
    steps.push(
      gridStep(
        346,
        350,
        "文件第 " + (i + 1) + " 行被写到 y = " + y + "。普通字符 1 的数值是 49，比较 49 == 1 为假。",
        rows,
        Array.from({ length: width }, (_, x) => row * width + x),
      ),
    );
  }
  const cells = rows.flat();
  steps.push(gridStep(363, 364, "返回数组。文件首个棋盘行写入底部。缺失行仍保留 null。", rows));
  return output(
    "源码读得 " +
      cells.filter((c) => c === "1").length +
      " 个活细胞，" +
      cells.filter((c) => c === "null").length +
      " 个槽位未填。",
    steps,
    cells,
    width,
  );
}

export const lab09 = [
  task(
    "next-generation",
    "从旧棋盘同步生成下一代",
    "ready",
    [life, 235, 291],
    "调整 0、1，给中心空格放置三个活邻居。跟随同一张旧盘数八个方向，然后查看整代一起更新的结果。",
    [lifeBoard, number("generations", "推进代数", 1, 1, 8)],
    nextGeneration,
    {
      initialSource: { lines: [244, 246] },
      action: "推演下一代",
      related: [source("课程多代演化用例", "lab09/tests/GameOfLifeTests.java", 77, 134)],
    },
  ),
  task(
    "neighbors",
    "计算一格的八邻域",
    "ready",
    [life, 261, 291],
    "坐标从左下角 (0, 0) 起算。沿源码循环检查附近位置，越界的邻居会被跳过。",
    [lifeBoard, number("x", "横坐标 x", 2, 0, 19), number("y", "纵坐标 y", 2, 0, 19)],
    (v) => {
      const board = readBoard(v.board),
        x = integer(v.x, 0, board[0].length - 1),
        y = integer(v.y, 0, board.length - 1);
      const trace = neighborTrace(board, x, y);
      return output(
        trace.count,
        [gridStep(261, 262, "CountCell 从 0 开始。", board, [trace.index]), ...trace.steps],
        board.flat(),
        board[0].length,
      );
    },
  ),
  task(
    "save-board",
    "把当前棋盘保存为文本",
    "ready",
    [life, 310, 329],
    "按「宽 高」写首行，再从 y 最高的一行往下保存。每个活格写 1，其余写 0。输出保留末尾换行。",
    [field("board", "棋盘，第一行在顶部", "010\n011\n100\n010", "textarea")],
    (v) => {
      const board = readBoard(v.board),
        w = board[0].length,
        h = board.length;
      const header = w + " " + h,
        lines = [header],
        steps = [step(311, 314, "先写尺寸「" + header + "」和一个换行。", [header])];
      board.forEach((row, r) => {
        const data = row.join("");
        lines.push(data);
        steps.push(
          gridStep(
            321,
            326,
            "读取内部 y = " + (h - r - 1) + " 的格子，追加 " + data + " 和换行。",
            board,
            Array.from({ length: w }, (_, i) => r * w + i),
          ),
        );
      });
      steps.push(step(328, 328, "FileUtils.writeFile 一次写出完整文本。", lines));
      return output(lines.join("\n") + "\n", steps, board.flat(), w);
    },
    { related: [source("课程保存样例", "lab09/tests/testFiles/saveTest.txt", 1, 5)] },
  ),
  task(
    "load-board",
    "载入文件为何丢失活细胞？",
    "debug",
    [life, 335, 365],
    "对照普通文本中的字符 1 和代码里的数值 1。再看第一行棋盘数据最终写到数组的哪一层。",
    [field("file", "包含尺寸行的存档文本", "3 2\n010\n101", "textarea")],
    loadBoard,
    { related: [source("课程载入测试使用全零棋盘", "lab09/tests/testFiles/loadTest.txt", 1, 4)] },
  ),
  task(
    "seed",
    "固定种子初始化生命棋盘",
    "course",
    [life, 33, 215],
    "课程构造器使用 50 × 50 棋盘，按列再按行读取 Java 随机数。输入种子与坐标，查看该格收到的那一次 nextInt(2)。",
    [
      number("seed", "随机种子", 7),
      number("x", "横坐标 x", 0, 0, 49),
      number("y", "纵坐标 y", 0, 0, 49),
    ],
    (v) => {
      const seed = integer(v.seed),
        x = integer(v.x, 0, 49),
        y = integer(v.y, 0, 49),
        draw = x * 50 + y + 1;
      const random = javaRandom(seed);
      let drawn;
      for (let i = 0; i < draw; i++) drawn = random(2);
      return output("坐标 (" + x + ", " + y + ") 为 " + (drawn === 0 ? "活细胞" : "空格") + "。", [
        step(33, 41, "使用种子 " + seed + " 创建 50 × 50 棋盘。"),
        step(180, 186, "先遍历 x 再遍历 y，该位置使用第 " + draw + " 次随机结果。"),
        step(208, 215, "nextInt(2) 得 " + drawn + "，0 对应 CELL，1 对应 NOTHING。", [drawn]),
      ]);
    },
  ),
  task(
    "boring-world",
    "课前示例 · 矩形填充",
    "course",
    ["lab09/src/gameoflife/BoringWorldDemo.java", 12, 36],
    "课程先创建 60 × 30 的空世界，再填一块宽 15、高 5 的水域。改变坐标，读出该位置。",
    [number("x", "横坐标 x", 20, 0, 59), number("y", "纵坐标 y", 5, 0, 29)],
    (v) => {
      const x = integer(v.x, 0, 59),
        y = integer(v.y, 0, 29),
        water = x >= 20 && x < 35 && y >= 5 && y < 10;
      return output(water ? "WATER" : "NOTHING", [
        step(20, 25, "初始化时所有位置都是 NOTHING。"),
        step(28, 32, "检查 20 ≤ x < 35 且 5 ≤ y < 10，结果为 " + water + "。", ["x = " + x, "y = " + y]),
      ]);
    },
  ),
  task(
    "random-world",
    "课前示例 · 随机地块",
    "course",
    ["lab09/src/gameoflife/RandomWorldDemo.java", 13, 45],
    "课程固定种子为 2873123。查看任一格得到的随机编号及其对应的地块。",
    [number("x", "横坐标 x", 1, 0, 49), number("y", "纵坐标 y", 2, 0, 49)],
    (v) => {
      const x = integer(v.x, 0, 49),
        y = integer(v.y, 0, 49),
        random = javaRandom(2873123),
        draw = x * 50 + y + 1;
      let value;
      for (let i = 0; i < draw; i++) value = random(3);
      const tile = ["WALL", "FLOWER", "NOTHING"][value];
      return output(tile, [
        step(16, 17, "以课程种子初始化生成器。"),
        step(23, 29, "按列找到第 " + draw + " 次抽取。"),
        step(40, 44, "nextInt(3) 得 " + value + "，返回 " + tile + "。", [String(value), tile]),
      ]);
    },
  ),
];

function scoreTrace(lines, previous) {
  const values = [0, 100, 300, 500, 800],
    steps = [step(132, 135, "准备计算 " + lines + " 行的增量，toAdd 初始为 0。", [previous, 0])];
  let delta = 0;
  if (lines >= 1 && lines <= 4) {
    for (let n = lines; n <= 4; n++) {
      delta = values[n];
      steps.push(
        step(
          135 + n,
          135 + n,
          "执行 case " + n + "，toAdd 赋为 " + delta + (n < 4 ? "，继续落入下一分支。" : "。"),
          ["case " + n, "toAdd = " + delta],
          [1],
        ),
      );
    }
  }
  const score = (previous + delta) | 0;
  steps.push(
    step(
      142,
      142,
      "原分数 " + previous + " + " + delta + " = " + score + "。",
      [previous, "+", delta, "=", score],
      [4],
    ),
  );
  return { steps: steps.map((s) => ({ ...s, columns: 1 })), score };
}

function clearLines(v) {
  const board = readBoard(v.board, 10),
    height = board.length,
    width = 10,
    previous = integer(v.score);
  const empty = () => Array(width).fill("0");
  const steps = [gridStep(150, 155, "从 y = 0 的底行往上扫。示例上方其余可见行均为空。", board)];
  let count = 0;
  for (let y = 0; y < height; y++) {
    const r = height - 1 - y,
      active = Array.from({ length: width }, (_, i) => r * width + i);
    const full = board[r].every((c) => c === "1");
    steps.push(
      gridStep(
        155,
        159,
        "检查 y = " + y + " 的 10 格，" + (full ? "该行已满。" : "发现空格，继续向上。"),
        board,
        active,
      ),
    );
    if (!full) continue;
    count++;
    board[r] = empty();
    steps.push(gridStep(161, 165, "清空 y = " + y + "，本次已消 " + count + " 行。", board, active));
    for (let dest = r; dest > 0; dest--) board[dest] = [...board[dest - 1]];
    board[0] = empty();
    steps.push(gridStep(178, 184, "上方各行向下搬一格，顶部补为空行。", board, active));
    steps.push(
      gridStep(167, 167, "i-- 后再做循环增量，下一轮仍检查刚搬下来的 y = " + y + "。", board, active),
    );
    y--;
  }
  steps.push(gridStep(172, 175, "结束扫描，向计分方法传入 " + count + "。", board));
  const scoring = scoreTrace(count, previous);
  steps.push(...scoring.steps);
  return output("清除 " + count + " 行，总分 " + scoring.score + "。", steps, board.flat(), width);
}

export const lab10 = [
  task(
    "clear-lines",
    "连续满行的清除与下移",
    "ready",
    [block, 132, 185],
    "从底部检查一个 10 列的小格阵。连续两行填满时，第一次下移之后必须重新检查同一高度。这里推演可见格阵底部的已占用状态。",
    [lineBoard, number("score", "原分数", 0)],
    clearLines,
    { initialSource: { lines: [161, 167] }, action: "检查满行" },
  ),
  task(
    "score",
    "计分 switch 的贯穿",
    "debug",
    [block, 132, 143],
    "课程源码的每个 case 都继续执行后续分支。换一个消行数，跟随 toAdd 的连续赋值，直到真正加进 score。",
    [number("lines", "本次清除行数", 2, 0, 20), number("score", "原分数", 0)],
    (v) => {
      const { score, steps } = scoreTrace(integer(v.lines, 0, 20), integer(v.score));
      return output(score, steps);
    },
  ),
  task(
    "key-dispatch",
    "按键会调用哪一个动作？",
    "ready",
    [block, 84, 125],
    "逐个读取源码里的按键并显示分派到的方法。若超过自动下落时间，当前调用会先下落并提前返回。",
    [field("keys", "按键队列", "a s d q w"), number("elapsed", "距上次动作经过的毫秒数", 100, 0, 5000)],
    (v) => {
      const keys = shortText(v.keys, 30).replaceAll(" ", "").split(""),
        elapsed = integer(v.elapsed, 0, 5000);
      if (elapsed > 1000)
        return output("dropDown()，本轮按键仍在队列中。", [
          step(87, 89, "已经过 " + elapsed + " 毫秒，超过 1000 毫秒。"),
          step(90, 91, "绘制后 return，尚未读取队列。", keys),
        ]);
      const actions = {
        a: [107, "tryMove(-1, 0)"],
        s: [110, "tryMove(0, -1)"],
        d: [113, "tryMove(1, 0)"],
        q: [116, "rotateLeft()"],
        w: [119, "rotateRight()"],
      };
      const calls = [],
        steps = [step(84, 87, "本轮未触发自动下落，检查按键队列。", keys)];
      keys.forEach((key, i) => {
        const action = actions[key];
        if (action) calls.push(action[1]);
        steps.push(
          step(
            action ? action[0] : 103,
            action ? action[0] + 2 : 106,
            "读到 " + key + "，" + (action ? "调用 " + action[1] : "没有匹配分支") + "。",
            keys,
            [i],
          ),
        );
      });
      steps.push(step(124, 124, "清空本轮输入后，调用绘制方法。"));
      return output(calls.join(" → ") || "本轮没有移动指令。", steps, calls);
    },
  ),
  task(
    "frame",
    "一次循环中的调用顺序",
    "ready",
    [block, 191, 209],
    "观察一次主循环。选择当前是否有可操作对象，再按步骤读生成、更新、渲染与清行的顺序。",
    [choice("state", "进入循环时", "缺少活动对象", ["缺少活动对象", "已有活动对象", "已经结束"])],
    (v) => {
      const steps = [step(191, 196, "检查 isGameOver()。")];
      if (v.state === "已经结束") return output("循环结束，不再执行本轮更新。", steps);
      const calls = [];
      if (v.state === "缺少活动对象") {
        calls.push("spawnPiece");
        steps.push(step(197, 200, "当前引用为 null，调用 spawnPiece。", calls));
      }
      for (const [line, name] of [
        [202, "updateBoard"],
        [203, "renderBoard"],
        [205, "clearLines"],
        [206, "renderBoard"],
      ]) {
        calls.push(name);
        steps.push(step(line, line, "本轮调用 " + name + "。", calls, [calls.length - 1]));
      }
      return output(calls.join(" → "), steps, calls);
    },
  ),
  task(
    "render-score",
    "分数显示使用的文本",
    "ready",
    [block, 215, 225],
    "给定内部 score，查看源码如何拼接文字以及把文字写到哪个位置。",
    [number("score", "当前分数", 800)],
    (v) => {
      const result = "Score:" + integer(v.score);
      return output(result, [
        step(218, 219, "设定字号 12。"),
        step(221, 222, "在坐标 (7, 19) 用白色绘制「" + result + "」。", [result]),
        step(224, 224, "调用 show 刷新显示。"),
      ]);
    },
  ),
  task(
    "record",
    "查看额外的提交文件",
    "course",
    ["lab10/src/magic_word.txt", 1, 1],
    "该文件在固定提交中为 0 字节。课程代码的消行、计分和输入处理可以分别在上方题目核对。",
  ),
];
