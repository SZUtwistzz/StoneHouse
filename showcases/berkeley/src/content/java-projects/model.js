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

const path = "proj0/src/game2048logic/Model.java";
const ex = (config) => exercise({ path, ...config });
const columnField = field("column", "一列方块，从上到下（0 表示空格）", "2,2,2,0");
const boardField = field("board", "每行一排方块（0 表示空格）", "2,4\n8,16", "textarea");

function tiles(raw, max = 8) {
  const tokens = list(raw, max);
  check(tokens.length > 0, "请至少填一个格子。");
  return tokens.map((token) => {
    if (["空", "空格", "·", "0"].includes(token)) return 0;
    const value = integer(token, "方块");
    check(
      value >= 2 && value <= 32768 && (value & (value - 1)) === 0,
      "方块可填 0 或 2 至 32768 中的 2 的幂。",
    );
    return value;
  });
}

const shown = (values) => values.map((v) => (v ? String(v) : "空"));

function moveTile(column, merged, row, steps) {
  const v = column[row];
  let dest = row;
  const snapshot = (msg, a, b, active) => steps.push(step(msg, a, b, shown(column), active));
  while (dest > 0 && column[dest - 1] === 0) {
    dest--;
    snapshot(`上方第 ${dest + 1} 格为空，目标位置向上移一格。`, 187, 189, [row, dest]);
  }
  let points = 0;
  if (dest > 0 && column[dest - 1] === v && !merged[dest - 1]) {
    dest--;
    points = v * 2;
    snapshot(`两个 ${v} 可以合并，本次得分 +${points}。`, 190, 192, [dest, row]);
  } else if (dest > 0) {
    const why = merged[dest - 1] && column[dest - 1] === v ? "目标格本轮已合并" : "相邻数值不同";
    snapshot(why + "，停止向上查找。", 190, 196, [dest - 1, row]);
  }
  if (dest === row) {
    snapshot(`第 ${row + 1} 格留在原位。`, 199, 200, [row]);
    return 0;
  }
  column[row] = 0;
  merged[row] = false;
  column[dest] = points || v;
  merged[dest] = points > 0;
  snapshot(`${points ? "合并" : "移入"}第 ${dest + 1} 格，格中现在是 ${column[dest]}。`, 201, 202, [
    dest,
  ]);
  return points;
}

function tilt(values, single = false) {
  const column = tiles(values.column);
  const merged = column.map(() => false);
  const steps = [];
  let score = 0;
  if (single) {
    const row = integer(values.row, "起始格") - 1;
    check(row >= 0 && row < column.length && column[row] !== 0, "起始格需要指向列中的一个非空方块。");
    score = moveTile(column, merged, row, steps);
  } else {
    for (let i = 0; i < column.length; i++) {
      steps.push(
        step(
          `从列顶扫描到第 ${i + 1} 格，${column[i] ? "处理 " + column[i] : "这里为空，跳过"}。`,
          214,
          column[i] ? 216 : 215,
          shown(column),
          [i],
        ),
      );
      if (column[i]) score += moveTile(column, merged, i, steps);
    }
  }
  return output(`${bracket(shown(column))} · 得分 +${score}`, steps, shown(column));
}

function readBoard(text) {
  const rows = String(text)
    .trim()
    .split(/[\n;；]+/)
    .map((row) => tiles(row, 4));
  check(
    rows.length <= 4 && rows.every((row) => row.length === rows.length),
    "请填 1×1 至 4×4 的正方形，每行用逗号分格。",
  );
  return rows;
}

function boardQuery(values, mode) {
  const rows = readBoard(values.board);
  const cells = shown(rows.flat());
  const n = rows.length;
  const pos = (x, y) => (n - 1 - y) * n + x;
  const steps = [];
  const add = (label, a, b, active = []) => steps.push(step(label, a, b, cells, active));
  const scan = (predicate, lines) => {
    for (let x = 0; x < n; x++)
      for (let y = 0; y < n; y++) {
        const i = pos(x, y);
        add(`检查 (${x}, ${y})，格中是 ${cells[i]}。`, ...lines, [i]);
        if (predicate(rows.flat()[i])) return true;
      }
    return false;
  };
  const all = rows.flat();
  const hasEmpty = all.includes(0);
  const hasMax = all.includes(2048);
  let found;
  if (mode === "empty") {
    found = scan((v) => v === 0, [89, 91]);
    add(`返回 ${found}。`, found ? 92 : 96, found ? 92 : 96);
  } else if (mode === "max") {
    found = scan((v) => v === 2048, [106, 110]);
    add(`返回 ${found}。`, found ? 111 : 116, found ? 111 : 116);
  } else {
    if (mode === "game" && hasMax) {
      add("找到 2048，逻辑或在第一个条件处结束。", 75, 76, [all.indexOf(2048)]);
      return output("true", steps, cells);
    }
    if (hasEmpty || hasMax) {
      found = true;
      add(
        hasEmpty ? "找到空格，立即返回 true。" : "提交在遇到 2048 时也返回 true。",
        hasEmpty ? 129 : 132,
        hasEmpty ? 130 : 133,
        [all.indexOf(hasEmpty ? 0 : 2048)],
      );
    } else {
      found = false;
      search: for (let x = 0; x < n; x++)
        for (let y = 0; y < n; y++) {
          const i = pos(x, y);
          for (const [dx, dy] of [
            [-1, 0],
            [0, 1],
            [1, 0],
            [0, -1],
          ]) {
            const tx = x + dx,
              ty = y + dy;
            if (tx < 0 || tx >= n || ty < 0 || ty >= n) continue;
            const j = pos(tx, ty);
            const equal = all[i] === all[j];
            add(
              `比较 (${x}, ${y}) 与 (${tx}, ${ty}) 的 ${all[i]}、${all[j]}。`,
              151,
              equal ? 155 : 153,
              [i, j],
            );
            if (equal) {
              found = true;
              break search;
            }
          }
        }
      if (!found) add("所有相邻方块都不同，返回 false。", 164, 164);
    }
    if (mode === "game") {
      found = !found;
      add(`gameOver 对可移动结果取反，得到 ${found}。`, 75, 76);
    }
  }
  return output(found, steps, cells);
}

export default [
  ex({
    id: "tilt-column",
    title: "一列方块的滑动与合并",
    summary:
      "从列顶逐格上推。合并得到的方块在同一次倾斜中只能参与一次，得分增加合并后的数值。初值来自课程的三块合并用例。",
    start: 181,
    end: 219,
    fields: [columnField],
    action: "向上推一列",
    run: tilt,
    related: {
      label: "三块合并的课程断言",
      path: "proj0/tests/game2048logic/TestTiltMerge.java",
      start: 27,
      end: 42,
    },
  }),
  ex({
    id: "tile-slide",
    title: "把一个方块推到尽头",
    summary: "指定从上往下数的起始格，观察它越过空格、停下或与等值方块合并。",
    start: 181,
    end: 205,
    fields: [
      field("column", "一列方块，从上到下", "0,4,0,4"),
      number("row", "起始格（从 1 开始）", 4, 1, 8),
    ],
    action: "推动方块",
    run: (v) => tilt(v, true),
  }),
  ex({
    id: "empty-space",
    title: "扫描空格",
    summary: "按列从左下角开始扫描，遇到第一个空格就返回。",
    start: 87,
    end: 97,
    fields: [{ ...boardField, value: "2,4\n8,0" }],
    action: "寻找空格",
    run: (v) => boardQuery(v, "empty"),
  }),
  ex({
    id: "max-tile",
    title: "寻找 2048",
    summary: "原方法逐格比较 MAX_PIECE，只有恰好等于 2048 的方块会命中。",
    start: 104,
    end: 117,
    fields: [{ ...boardField, value: "2,2048\n4,8" }],
    action: "检查最大方块",
    run: (v) => boardQuery(v, "max"),
  }),
  ex({
    id: "move-exists",
    title: "还有可走的一步吗",
    summary:
      "先检查空格与 2048，再比较上下左右邻居。输入一个填满且含 2048 的棋盘，可观察提交中的提前返回。",
    start: 125,
    end: 165,
    fields: [boardField],
    action: "检查相邻方块",
    run: (v) => boardQuery(v, "moves"),
  }),
  ex({
    id: "game-over",
    title: "合并两个结束条件",
    status: "course",
    summary: "课程框架用逻辑或组合 maxTileExists 与 atLeastOneMoveExists，两个判断由作者实现。",
    start: 75,
    end: 165,
    fields: [boardField],
    action: "判断是否结束",
    run: (v) => boardQuery(v, "game"),
  }),
  ex({
    id: "tilt-view",
    title: "切换倾斜方向",
    summary:
      "只观察一条线。南北用从上到下的一列，东西用从左到右的一行。改变视角后，源码仍调用同一个向上处理函数。",
    start: 221,
    end: 236,
    fields: [
      field("column", "单行或单列，从上到下／从左到右", "2,2,2,0"),
      select("side", "方向", ["NORTH", "SOUTH", "WEST", "EAST"]),
    ],
    action: "切换视角并移动",
    run(v) {
      const strip = tiles(v.column),
        reverse = ["SOUTH", "EAST"].includes(v.side);
      const oriented = reverse ? [...strip].reverse() : strip;
      const tilted = tilt({ column: oriented.join(",") });
      const final = reverse ? [...tilted.cells].reverse() : tilted.cells;
      const steps = [
        step("清除前一次移动的合并标记。", 233, 235, shown(strip)),
        step(`将 ${v.side} 当作上方。`, 223, 223, shown(oriented)),
        step("按视角处理这一行或列。", 224, 225, tilted.cells),
        step("恢复 NORTH 视角。", 228, 228, final),
      ];
      return output(bracket(final) + " · " + tilted.result.split(" · ")[1], steps, final);
    },
  }),
];
