import {
  exercise,
  number,
  select,
  listField,
  requireInput,
  sourcePath,
  step,
  output,
  floatText,
} from "./shared.js";

const item = (...args) => exercise("hog", ...args);
const sequence = (value = "2 1 5") => listField("seq", "循环骰序（空格分隔）", value, 32, 1, 20);
const rolls = (value = 3, min = 0) => number("n", "掷骰数", value, min, 10);
const scores = () => [number("score", "己方分数", 7, 0, 200), number("opp", "对手分数", 23, 0, 200)];
function die(seq) {
  requireInput(seq.length > 0, "至少填写一个骰面。");
  let index = 0;
  return () => seq[index++ % seq.length];
}
function roll(n, next, steps) {
  let sum = 0,
    one = false;
  const faces = [];
  for (let i = 0; i < n; i++) {
    const face = next();
    faces.push(face);
    sum += face;
    if (face === 1) one = true;
    if (steps)
      steps.push(
        step(
          `第 ${i + 1} 颗是 ${face}，累计 ${sum}${one ? "，已经出现过 1" : ""}。`,
          27,
          32,
          [...faces, ...Array(n - i - 1).fill("·")],
          [i],
        ),
      );
  }
  if (steps)
    steps.push(
      step(
        one ? "所有骰子都已读完，其中出现过 1，这次只得 1 分。" : `所有骰子都已读完，返回总和 ${sum}。`,
        one ? 34 : 36,
        one ? 35 : 37,
        faces,
        faces.flatMap((v, i) => (v === 1 ? [i] : [])),
      ),
    );
  return one ? 1 : sum;
}
function boar(score, opp, steps) {
  const ten = Math.floor(opp / 10) % 10,
    unit = score % 10,
    base = 3 * Math.abs(ten - unit);
  if (steps) {
    steps.push(step(`取对手十位 ${ten}、己方个位 ${unit}。`, 50, 51, [ten, unit], [0, 1]));
    steps.push(
      step(
        base ? `两数之差乘 3 得到 ${base}。` : "两位数相同，得分由 0 调整为 1。",
        52,
        base ? 52 : 55,
        [ten, unit, base || 1],
        [2],
      ),
    );
  }
  return base || 1;
}
function factors(n) {
  const result = [];
  for (let i = 1; i <= n; i++) if (n % i === 0) result.push(i);
  return result;
}
function sus(n, steps) {
  const count = factors(n).length;
  if (steps)
    steps.push(
      step(
        `${n} 有 ${count} 个正因数。${count === 3 || count === 4 ? "进入升级分支。" : "直接保留原分数。"}`,
        114,
        114,
        [n, count],
        [1],
      ),
    );
  if (count === 3 || count === 4) {
    while (factors(n).length !== 2) {
      const previous = n++;
      if (steps) steps.push(step(`${previous} 不是质数，继续试 ${n}。`, 115, 116, [previous, n], [1]));
    }
  }
  if (steps) steps.push(step(`返回总分 ${n}。`, 117, 117, [n]));
  return n;
}
function points(n, score, opp, next) {
  return n === 0 ? boar(score, opp) : roll(n, next);
}
function runTurn(v) {
  const rollsZero = v.n === 0;
  const result = points(v.n, v.score, v.opp, die(v.seq));
  return output(result, [
    step(
      rollsZero
        ? `掷 0 颗，按双方分数调用 boar_brawl，得 ${result}。`
        : `掷 ${v.n} 颗，调用 roll_dice，本回合得 ${result}。`,
      rollsZero ? 74 : 76,
      rollsZero ? 75 : 77,
      [v.n, result],
      [1],
    ),
  ]);
}
const samples = () => number("samples", "每组样本数", 10, 1, 200);
const sampleAverage = (n, count, next) => {
  let sum = 0;
  for (let i = 0; i < count; i++) sum += roll(n, next);
  return sum / count;
};
const strategies = ["固定 3 颗", "固定 5 颗", "落后掷 6，否则掷 5", "固定 0 颗"];
function strategy(name, score, opp) {
  if (name === strategies[2]) return score < opp ? 6 : 5;
  return name === strategies[0] ? 3 : name === strategies[1] ? 5 : 0;
}
function plan(v, adjusted) {
  const gain = boar(v.score, v.opp),
    steps = [];
  let diff = gain;
  if (adjusted) {
    const newScore = sus(v.score + gain);
    diff = newScore - v.score;
    steps.push(
      step(
        `零骰原得 ${gain} 分，总分调整到 ${newScore}，净增 ${diff}。`,
        339,
        341,
        [v.score, newScore, diff],
        [2],
      ),
    );
  } else steps.push(step(`零骰按 Boar Brawl 可得 ${gain} 分。`, 329, 329, [v.score, v.opp, gain], [2]));
  const take = diff >= v.threshold;
  const line = adjusted ? (take ? 342 : 344) : take ? 329 : 331;
  steps.push(
    step(
      `净增 ${diff} ${take ? "达到" : "低于"}阈值 ${v.threshold}，选择 ${take ? 0 : v.n} 颗骰子。`,
      line,
      take ? line + 1 : adjusted ? line : 332,
      [diff, v.threshold, take ? 0 : v.n],
      [2],
    ),
  );
  return output(take ? 0 : v.n, steps);
}
export default [
  item(
    "roll-dice",
    "01 · 逐颗掷骰计分",
    "按给定骰序逐颗揭开。即便已经碰到 1，代码仍会耗尽本轮规定的骰数。",
    13,
    38,
    [sequence(), rolls(3, 1)],
    ({ seq, n }) => {
      const steps = [],
        points = roll(n, die(seq), steps);
      return output(points, steps, [], [], {
        initial: { result: `本回合掷 ${n} 颗骰子。`, cells: Array(n).fill("·") },
      });
    },
    { action: "掷骰" },
  ),
  item(
    "boar-brawl",
    "02 · 零骰计分",
    "取对手的十位和己方的个位，以差的绝对值乘三，最低得一分。",
    41,
    56,
    scores(),
    ({ score, opp }) => {
      const steps = [];
      return output(boar(score, opp, steps), steps);
    },
  ),
  item(
    "take-turn",
    "03 · 单回合分流",
    "选择掷骰数，观察零骰和普通掷骰会调用哪条计分规则。",
    59,
    78,
    [rolls(0), ...scores(), sequence()],
    runTurn,
  ),
  item(
    "num-factors",
    "04a · 因数个数",
    "逐个检查从 1 到 n 的候选值，整除时才增加计数。",
    99,
    108,
    [number("n", "分数 n", 12, 0, 200)],
    ({ n }) => {
      const fs = factors(n),
        steps = fs.map((v, i) =>
          step(`${v} 整除 ${n}，计数变为 ${i + 1}。`, 104, 106, fs.slice(0, i + 1), [i]),
        );
      steps.push(step(`共有 ${fs.length} 个因数。`, 107, 107, fs));
      return output(fs.length, steps);
    },
  ),
  item(
    "sus-points",
    "04b · 特殊分数升级",
    "总分恰有三个或四个因数时，沿整数向上找到第一个质数。",
    110,
    118,
    [number("score", "当前总分", 16, 0, 200)],
    ({ score }) => {
      const steps = [];
      return output(sus(score, steps), steps);
    },
  ),
  item(
    "sus-update",
    "04c · 更新回合总分",
    "先把回合分数加到旧总分，再对新总分应用特殊计分。",
    120,
    129,
    [rolls(0), ...scores(), sequence()],
    (v) => {
      const gain = points(v.n, v.score, v.opp, die(v.seq)),
        base = v.score + gain,
        updated = sus(base);
      return output(updated, [
        step(`旧分 ${v.score} 加本轮 ${gain}，暂为 ${base}。`, 126, 126, [v.score, gain, base], [2]),
        step(`sus_points(${base}) 返回 ${updated}。`, 128, 128, [base, updated], [1]),
      ]);
    },
  ),
  item(
    "play",
    "05 · 两位玩家轮流行动",
    "设定两种策略、目标分和骰序。两位玩家共用同一颗循环测试骰。",
    139,
    175,
    [
      select("p0", "玩家 0 的策略", strategies, strategies[0]),
      select("p1", "玩家 1 的策略", strategies, strategies[1]),
      number("goal", "目标分", 20, 1, 80),
      select("rule", "计分规则", ["含 Sus Fuss", "普通更新"]),
      sequence("2 3 1 5"),
    ],
    (v) => {
      const next = die(v.seq),
        scores = [0, 0],
        steps = [];
      let who = 0;
      while (scores[0] < v.goal && scores[1] < v.goal) {
        const other = 1 - who,
          n = strategy(who ? v.p1 : v.p0, scores[who], scores[other]),
          gain = points(n, scores[who], scores[other], next);
        const base = scores[who] + gain;
        scores[who] = v.rule === "含 Sus Fuss" ? sus(base) : base;
        steps.push(
          step(
            `玩家 ${who} 掷 ${n} 颗，本轮得 ${gain} 分，更新后总分 ${scores[who]}。`,
            who ? 171 : 169,
            who ? 172 : 170,
            scores,
            [who],
          ),
        );
        who = other;
      }
      steps.push(step(`有人达到 ${v.goal} 分，按玩家 0、1 的顺序返回比分。`, 175, 175, scores));
      return output(`(${scores.join(", ")})`, steps);
    },
  ),
  item(
    "always-roll",
    "06 · 生成固定策略",
    "闭包记住 n，比较两种比分下这份策略如何作答。",
    183,
    202,
    [rolls(3), ...scores()],
    ({ n, score, opp }) =>
      output(n, [
        step(`创建闭包，捕获 n = ${n}。`, 199, 201, [n]),
        step(`传入比分 ${score} 和 ${opp}，策略返回 ${n}。`, 199, 200, [score, opp, n], [2]),
      ]),
  ),
  item(
    "is-always-roll",
    "07 · 策略是否恒定",
    "以 (0, 0) 为基准，逐一检验目标分内的比分组合。遇到反例就提前结束。",
    220,
    239,
    [select("strategy", "待测策略", strategies, strategies[2]), number("goal", "目标分", 4, 1, 15)],
    ({ strategy: name, goal }) => {
      const base = strategy(name, 0, 0),
        steps = [];
      for (let i = 0; i < goal; i++) {
        for (let j = 0; j < goal; j++) {
          const n = strategy(name, i, j);
          if (n !== base)
            return output(false, [
              ...steps,
              step(`反例 (${i}, ${j}) 返回 ${n}，与基准 ${base} 不同。`, 236, 237, [i, j, n], [2]),
            ]);
        }
        steps.push(
          step(`己方 ${i} 分时已检验对手的 ${goal} 种比分，均返回 ${base}。`, 234, 236, [i, goal, base]),
        );
      }
      return output(true, [...steps, step("所有比分的答复都相同。", 238)]);
    },
  ),
  item(
    "make-averaged",
    "08 · 多次取样求平均",
    "重复调用掷骰函数，每次从上次停下的位置继续读取骰序。",
    242,
    261,
    [sequence("4 2 5 1"), rolls(1, 1), samples()],
    ({ seq, n, samples }) => {
      const next = die(seq),
        steps = [];
      let sum = 0;
      for (let i = 0; i < samples; i++) {
        const value = roll(n, next);
        sum += value;
        steps.push(
          step(`第 ${i + 1} 次取样得到 ${value}，累计 ${sum}。`, 257, 258, [i + 1, value, sum], [2]),
        );
      }
      steps.push(step(`将总分 ${sum} 除以 ${samples}。`, 259, 259, [sum, samples]));
      return output(floatText(sum / samples), steps);
    },
  ),
  item(
    "max-scoring-num-rolls",
    "09 · 选择平均分最高的骰数",
    "从一颗到十颗逐一估计平均分，严格超过现有纪录才替换。",
    264,
    285,
    [sequence("1 6"), samples()],
    ({ seq, samples }) => {
      const next = die(seq),
        steps = [];
      let best = 0,
        chosen = 1;
      for (let n = 1; n <= 10; n++) {
        const avg = sampleAverage(n, samples, next),
          update = avg > best;
        if (update) {
          best = avg;
          chosen = n;
        }
        steps.push(
          step(
            `${n} 颗的平均分为 ${floatText(avg)}，当前最佳为 ${chosen} 颗。`,
            277,
            update ? 282 : 280,
            [n, avg, chosen],
            [2],
          ),
        );
      }
      return output(chosen, steps);
    },
  ),
  item(
    "boar-strategy",
    "10 · 零骰阈值策略",
    "只看 Boar Brawl 的得分，足够高便选零骰。",
    324,
    333,
    [...scores(), number("threshold", "阈值", 11, 0, 80), rolls(6)],
    (v) => plan(v, false),
  ),
  item(
    "sus-strategy",
    "11 · 计入升级的策略",
    "在比较阈值前，先考虑零骰是否会触发总分升级。",
    336,
    345,
    [...scores(), number("threshold", "阈值", 11, 0, 80), rolls(6)],
    (v) => plan(v, true),
  ),
  item(
    "final-strategy",
    "12 · 自选最终策略",
    "代码保留了课程的默认返回值 6，策略说明也仍是占位。改变双方分数可核对这个行为。",
    348,
    356,
    scores(),
    ({ score, opp }) =>
      output(6, [
        step(`传入 (${score}, ${opp})，可执行语句直接返回 6。`, 355, 355, [score, opp, 6], [2]),
      ]),
    { status: "partial" },
  ),
  item(
    "test-dice",
    "00 · 循环测试骰",
    "课程提供的测试骰按顺序给出点数，到达末尾就绕回开头。",
    27,
    53,
    [sequence("4 1 2"), number("calls", "连续调用次数", 4, 1, 20)],
    ({ seq, calls }) => {
      const next = die(seq),
        values = [],
        steps = [];
      for (let i = 0; i < calls; i++) {
        const x = next();
        values.push(x);
        steps.push(step(`第 ${i + 1} 次调用读到 ${x}。`, 50, 52, seq, [i % seq.length]));
      }
      return output(values, steps);
    },
    { status: "course", path: sourcePath("hog").replace("hog.py", "dice.py") },
  ),
];
