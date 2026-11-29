import {
  exercise,
  text,
  number,
  select,
  func,
  applyFn,
  listField,
  structured,
  requireInput,
  py,
  step,
  output,
  assertTree,
  linkRepr,
  floatText,
} from "./shared.js";

const item =
  (key) =>
  (...args) =>
    exercise(key, ...args);
const l0 = item("lab00"),
  l1 = item("lab01"),
  l2 = item("lab02"),
  l3 = item("lab03"),
  l4 = item("lab04"),
  l5 = item("lab05"),
  l7 = item("lab07");
const natural = (key, label, value) => number(key, label, value, 0, Number.MAX_SAFE_INTEGER);
const list = (v, label = "数列（空格分隔）") => listField("s", label, v);
const bool = (v) => (v ? "True" : "False");

const lab00 = [
  l0(
    "twenty-twenty-five",
    "用四项算出 2025",
    "先预测这个无参函数的返回值，再单步展开个位、十位、百位和千位的贡献。",
    1,
    8,
    [text("guess", "你的预测（可留空）", "", 18)],
    ({ guess }) => {
      const terms = [
          [2, 1000],
          [0, 100],
          [2, 10],
          [5, 1],
        ],
        steps = [];
      let total = 0;
      terms.forEach(([a, b], i) => {
        total += a * b;
        steps.push(
          step(
            `${a} × ${b} 贡献 ${a * b}，累计 ${total}。`,
            8,
            8,
            terms.map(([x, y], j) => (j <= i ? x * y : "·")),
            [i],
          ),
        );
      });
      const result = guess.trim()
        ? `${total} · ${Number(guess) === total ? "预测正确" : "你的预测为 " + guess}`
        : String(total);
      steps[steps.length - 1].result = result;
      return output(result, steps, [], [], {
        initial: { result: "2 × 1000 + 0 × 100 + 2 × 10 + 5 × 1 = ?", cells: [] },
      });
    },
    { action: "揭示结果" },
  ),
];
lab00[0].advanceAction = true;

const lab01 = [
  l1(
    "falling",
    "递减连乘",
    "从 n 起连续取 k 个降序整数相乘。k 为 0 时返回 1。",
    1,
    22,
    [number("n", "起点 n", 5, 0, 100), number("k", "因子数 k", 3, 0, 24)],
    ({ n, k }) => {
      let value = 1n;
      const steps = [];
      if (!k) return output(1, [step("不取任何因子，直接返回 1。", 15, 16, [1])]);
      while (k > 0) {
        k--;
        value *= BigInt(n);
        steps.push(step(`乘入 ${n} 得 ${value}，还需取 ${k} 个因子。`, 18, 21, [n, value, k], [1]));
        n--;
      }
      return output(value, steps);
    },
  ),
  l1(
    "divisible-by-k",
    "打印整除项并计数",
    "在 1 到 n 之间查找 k 的倍数，分别观察打印记录和返回的个数。",
    25,
    51,
    [number("n", "上界 n", 10, 0, 80), number("k", "除数 k", 3, 0, 80)],
    ({ n, k }) => {
      const matches = [],
        steps = [];
      if (!k && n)
        return output("ZeroDivisionError: integer modulo by zero", [
          step("第一次尝试计算 i % 0，发生除零异常。", 47, 48),
        ]);
      for (let i = 1; i <= n; i++) {
        if (i % k === 0) {
          matches.push(i);
          steps.push(
            step(`打印 ${i}，计数变为 ${matches.length}。`, 48, 50, matches, [matches.length - 1]),
          );
        }
      }
      steps.push(step(`返回命中个数 ${matches.length}。`, 51, 51, matches));
      return output(
        `打印 ${matches.length ? matches.join("、") : "（无）"}，返回 ${matches.length}`,
        steps,
      );
    },
  ),
  l1(
    "sum-digits",
    "数位求和",
    "反复取出末位，把它加入和，再通过整除 10 去掉这一位。",
    54,
    72,
    [natural("n", "非负整数", 4224)],
    ({ n }) => {
      let sum = 0;
      const steps = [];
      while (n > 0) {
        const d = n % 10;
        sum += d;
        n = Math.floor(n / 10);
        steps.push(step(`取出 ${d}，剩 ${n}，当前和为 ${sum}。`, 69, 71, [d, n, sum], [2]));
      }
      steps.push(step(`返回数位和 ${sum}。`, 72, 72, [sum]));
      return output(sum, steps);
    },
  ),
  l1(
    "double-eights-loop",
    "连续的 8 · 循环调试",
    "观察 n 何时缩短。末位遇到其他数字时，循环会一直停在同一个 n。",
    74,
    99,
    [natural("n", "非负整数 n", 18)],
    ({ n }) => {
      const steps = [];
      let count = 0;
      while (n > 0) {
        const last = n % 10;
        if (last !== 8) {
          steps.push(
            step(
              `末位为 ${last}，跳过更新，下一轮仍是 n = ${n}。`,
              91,
              94,
              [`n = ${n}`, `count = ${count}`],
              [0],
            ),
          );
          return output(`循环停滞 · n = ${n}，count = ${count}`, steps);
        }
        count++;
        n = Math.floor(n / 10);
        steps.push(step(`读到 8，count = ${count}，n 变为 ${n}。`, 92, 94, [n, count], [0, 1]));
      }
      steps.push(
        step(
          `比较 ${count} == 2，返回 ${bool(count === 2)}。`,
          count === 2 ? 96 : 98,
          count === 2 ? 97 : 99,
          [count],
        ),
      );
      return output(count === 2, steps);
    },
    { status: "debug", action: "定位循环" },
  ),
];

function composite({ f, g, x }) {
  const gx = applyFn(g, x),
    fx = applyFn(f, x),
    a = applyFn(f, gx),
    b = applyFn(g, fx);
  return output(a === b, [
    step(`从内到外计算 f(g(${x}))，${x} → ${gx} → ${a}。`, 18, 18, [x, gx, a], [2]),
    step(`交换次序计算 g(f(${x}))，${x} → ${fx} → ${b}。`, 18, 18, [x, fx, b], [2]),
    step(`比较 ${a} 和 ${b}。`, a === b ? 18 : 20, a === b ? 19 : 21, [a, b], [0, 1]),
  ]);
}
const lab02 = [
  l2(
    "composite-identity",
    "交换函数调用顺序",
    "在同一个输入上计算 f(g(x)) 和 g(f(x))，观察布尔结果。",
    2,
    22,
    [func("f", "函数 f", "平方"), func("g", "函数 g", "加一"), number("x", "输入 x", 2)],
    composite,
  ),
  l2(
    "count-cond",
    "按条件计数",
    "把条件函数交给闭包，统计 1 至 n 之间有多少个数符合它。",
    42,
    74,
    [number("n", "上界 n", 10, 0, 100), select("which", "条件", ["n × i 的数位和等于 5", "i 是质数"])],
    ({ n, which }) => {
      const hits = [],
        steps = [];
      for (let i = 1; i <= n; i++) {
        let ok;
        if (which === "i 是质数") {
          ok = i > 1;
          for (let k = 2; k * k <= i && ok; k++) if (i % k === 0) ok = false;
        } else ok = [...String(n * i)].reduce((sum, c) => sum + Number(c), 0) === 5;
        if (ok) hits.push(i);
        steps.push(
          step(
            `i = ${i}，条件为 ${bool(ok)}，累计 ${hits.length}。`,
            70,
            ok ? 72 : 71,
            [i, hits.length],
            [ok ? 1 : 0],
          ),
        );
      }
      steps.push(step(`返回 ${hits.length}。`, 73, 73, hits));
      return output(hits.length, steps);
    },
  ),
  l2(
    "multiple",
    "最小公倍数",
    "从较大值向下查找公因数，找到第一个后再计算最小公倍数。",
    78,
    96,
    [number("a", "正整数 a", 14, 1, 120), number("b", "正整数 b", 21, 1, 120)],
    ({ a, b }) => {
      const steps = [];
      if (a > b) {
        [a, b] = [b, a];
        steps.push(step("交换两数，把较小值放入 a。", 87, 90, [a, b]));
      }
      for (let i = b; i >= 1; i--) {
        const ok = a % i === 0 && b % i === 0;
        steps.push(
          step(
            `${i} ${ok ? "同时整除这两个数，停止查找" : "不能同时整除这两个数"}。`,
            92,
            ok ? 95 : 93,
            [a, b, i],
            [2],
          ),
        );
        if (ok) {
          const v = i * (a / i) * (b / i);
          steps.push(step(`${i} × ${a / i} × ${b / i} = ${v}。`, 96, 96, [v]));
          return output(v, steps);
        }
      }
    },
  ),
  l2(
    "cycle",
    "三个函数轮流调用",
    "按 f₁、f₂、f₃ 的顺序循环，将上一次结果作为下一次输入。",
    100,
    140,
    [
      func("f1", "f₁", "加一"),
      func("f2", "f₂", "乘二"),
      func("f3", "f₃", "加一"),
      number("n", "调用次数", 5, 0, 20),
      number("x", "起点", 2),
    ],
    ({ f1, f2, f3, n, x }) => {
      const order = [f1, f2, f3],
        steps = [];
      let value = BigInt(x);
      for (let i = 0; i < n; i++) {
        const slot = i % 3,
          previous = value;
        value = applyFn(order[slot], value);
        steps.push(
          step(
            `第 ${i + 1} 次轮到 f${slot + 1}，${previous} → ${value}。`,
            131 + 2 * slot,
            132 + 2 * slot,
            order,
            [slot],
          ),
        );
      }
      steps.push(step(`返回 ${value}。`, 138, 138, [value]));
      return output(value, steps);
    },
  ),
];

function closeRun({ s, k }, collect) {
  const matches = [],
    steps = [];
  s.forEach((v, i) => {
    const take = v - i <= k;
    if (take) matches.push(v);
    steps.push(
      step(
        `下标 ${i} 的差是 ${v} − ${i} = ${v - i}，${take ? "计入" : "跳过"}。`,
        collect ? 53 : 35,
        collect ? 53 : take ? 38 : 37,
        s,
        [i],
      ),
    );
  });
  steps.push(
    step(
      collect ? "返回筛选出的列表。" : `返回计数 ${matches.length}。`,
      collect ? 53 : 39,
      collect ? 53 : 39,
      matches,
    ),
  );
  return output(collect ? matches : matches.length, steps);
}
const closeFields = () => [list("6 2 4 3 5"), number("k", "距离上限 k", 1, 0, 100)];
const lab03 = [
  l3(
    "print-if",
    "按条件打印",
    "逐项检查谓词，命中的数会被打印。这个函数的返回值是 None。",
    4,
    19,
    [list("3 4 5 6"), select("condition", "筛选条件", ["大于 4", "偶数", "正数"])],
    ({ s, condition }) => {
      const hits = [],
        steps = [];
      s.forEach((v, i) => {
        const take = condition === "大于 4" ? v > 4 : condition === "偶数" ? v % 2 === 0 : v > 0;
        if (take) hits.push(v);
        steps.push(step(`${v} ${take ? "满足条件，打印此值" : "跳过"}。`, 16, take ? 19 : 18, s, [i]));
      });
      if (!steps.length) steps.push(step("列表为空，循环结束。", 16));
      return output(`打印 ${hits.length ? hits.join("、") : "（无）"}，返回 None`, steps);
    },
  ),
  l3(
    "close",
    "接近下标的项数",
    "提交用 s[i] − i ≤ k 来计数。试试负差值，观察它也会被计入。",
    21,
    39,
    closeFields(),
    (v) => closeRun(v, false),
    { status: "debug" },
  ),
  l3(
    "close-list",
    "接近下标的列表",
    "列表推导式保留 s[i] − i ≤ k 的项。这个实现没有对差值取绝对值。",
    42,
    53,
    closeFields(),
    (v) => closeRun(v, true),
    { status: "debug" },
  ),
  l3(
    "squares",
    "筛出完全平方数",
    "只保留平方根为整数的数，并返回它们的整数平方根。",
    58,
    69,
    [list("8 49 8 9 2 1 100 102")],
    ({ s }) => {
      const result = [],
        steps = [];
      for (const [i, v] of s.entries()) {
        if (v < 0)
          return output("ValueError: math domain error", [
            ...steps,
            step(`sqrt(${v}) 在实数域中报错。`, 69, 69, s, [i]),
          ]);
        const root = Math.sqrt(v),
          exact = Number.isInteger(root);
        if (exact) result.push(root);
        steps.push(
          step(exact ? `${v} 的平方根是整数 ${root}。` : `${v} 的平方根不是整数，跳过。`, 69, 69, s, [
            i,
          ]),
        );
      }
      if (!steps.length) steps.push(step("输入为空，返回空表。", 69));
      return output(result, steps, result);
    },
  ),
  l3(
    "double-eights-recursive",
    "连续的 8 · 递归",
    "从右向左观察最后两位，发现 88 就结束递归。",
    72,
    102,
    [natural("n", "非负整数 n", 538835)],
    ({ n }) => {
      const steps = [];
      while (n > 10) {
        const last = n % 100;
        if (last === 88)
          return output(true, [...steps, step("末两位为 88，返回 True。", 99, 100, [n, "88"], [1])]);
        const next = Math.floor(n / 10);
        steps.push(
          step(`末两位为 ${String(last).padStart(2, "0")}，继续处理 ${next}。`, 96, 102, [n, next], [1]),
        );
        n = next;
      }
      steps.push(step(`${n} 不大于 10，返回 False。`, 94, 95, [n]));
      return output(false, steps);
    },
  ),
  l3(
    "make-onion",
    "有限步数内能否到达",
    "先尝试 f，再尝试 g。一支已经到达目标，另一支便不会执行。",
    106,
    137,
    [
      func("f", "函数 f", "加一", ["加一", "乘二", "乘三"]),
      func("g", "函数 g", "乘二", ["加一", "乘二", "乘三"]),
      number("x", "起点", 1, -50, 50),
      number("y", "目标", 4, -200, 200),
      number("limit", "步数上限", 2, 0, 5),
    ],
    ({ f, g, x, y, limit }) => {
      const steps = [];
      function visit(v, cap) {
        if (cap < 0) {
          steps.push(step(`${v} 的剩余步数为 −1，这一支返回 False。`, 131, 132, [v, cap]));
          return false;
        }
        if (v === y) {
          steps.push(step(`到达目标 ${y}，剩余 ${cap} 步。`, 133, 134, [v, y], [0, 1]));
          return true;
        }
        for (const [name, fn] of [
          ["f", f],
          ["g", g],
        ]) {
          const next = applyFn(fn, v);
          steps.push(
            step(`从 ${v} 尝试 ${name}（${fn}），进入 ${next}。`, 135, 136, [v, next, cap - 1], [1]),
          );
          if (visit(next, cap - 1)) return true;
        }
        return false;
      }
      return output(visit(x, limit), steps);
    },
  ),
];

function coords(raw) {
  const parts = raw.trim().split(/[,\s，]+/u),
    xy = parts.map(Number);
  requireInput(
    parts.length === 2 &&
      parts.every((v) => v !== "") &&
      xy.every((n) => Number.isFinite(n) && Math.abs(n) <= 10000),
    "每个坐标请填写一对数值，例如 3,4。",
  );
  return xy;
}
const cityFields = () => [text("a", "城市 A 的坐标", "0,0", 45), text("b", "城市 B 的坐标", "3,4", 45)];
function distance(a, b) {
  return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2);
}
const lab04 = [
  l4(
    "divide",
    "按整除关系分组",
    "逐个取键，把能被这个键整除的值保留在对应列表中。",
    1,
    10,
    [listField("keys", "键（空格分隔）", "3 4 5"), listField("values", "备选数列", "8 9 10 11 12")],
    ({ keys, values }) => {
      const map = new Map(),
        steps = [];
      for (const k of keys) {
        if (k === 0 && values.length)
          return output("ZeroDivisionError: integer modulo by zero", [
            ...steps,
            step("列表推导式尝试以 0 作除数。", 10, 10, [0]),
          ]);
        const group = values.filter((v) => v % k === 0);
        map.set(k, group);
        steps.push(step(`键 ${k} 收到 ${py(group)}。`, 10, 10, [k, ...group], [0]));
      }
      if (!steps.length) steps.push(step("键表为空，返回空字典。", 10));
      return output(`{${[...map].map(([k, v]) => `${k}: ${py(v)}`).join(", ")}}`, steps);
    },
  ),
  l4(
    "buy",
    "按预算买水果",
    "苹果和橙子每种至少一个，逐项试数量，找出刚好花完预算的搭配。",
    13,
    35,
    [
      number("apples", "苹果单价", 2, 1, 30),
      number("oranges", "橙子单价", 3, 1, 30),
      number("total", "预算", 7, 0, 30),
    ],
    ({ apples, oranges, total }) => {
      const results = [],
        steps = [];
      for (let a = 1; a <= Math.floor(total / apples); a++) {
        const left = total - a * apples;
        steps.push(step(`取 ${a} 个苹果，剩 ${left}，递归尝试橙子。`, 31, 34, [a, left], [1]));
        for (let o = 1; o <= Math.floor(left / oranges); o++) {
          const rest = left - o * oranges;
          if (!rest) {
            const cart = `[${a} apple${a === 1 ? "" : "s"}][${o} orange${o === 1 ? "" : "s"}]`;
            results.push(cart);
            steps.push(step(`剩余预算为零，打印 ${cart}。`, 28, 29, [a, o, rest], [2]));
          } else
            steps.push(step(`取 ${o} 个橙子，水果已选完，还剩 ${rest}。`, 28, 30, [a, o, rest], [2]));
        }
      }
      if (!steps.length) steps.push(step("没有可选的正数量，递归结束。", 30, 34));
      return output(results.length ? results.join("\n") : "无打印结果", steps);
    },
  ),
  l4(
    "distance",
    "城市间的平面距离",
    "通过选择器读取两个坐标，再用两轴差值的平方和开平方。",
    55,
    69,
    cityFields(),
    (v) => {
      const a = coords(v.a),
        b = coords(v.b),
        d = distance(a, b);
      return output(floatText(d), [
        step("分别读取 A、B 的两个坐标。", 67, 68, [py(a), py(b)]),
        step(`两轴差为 ${a[0] - b[0]}、${a[1] - b[1]}，距离为 ${floatText(d)}。`, 69, 69, [d], [0]),
      ]);
    },
  ),
  l4(
    "closer-city",
    "离哪座城市更近",
    "比较目标点到 A、B 的距离。等距时题意指定 B，当前分支返回 A。",
    71,
    93,
    [...cityFields(), text("point", "目标点坐标", "1,1", 45)],
    (v) => {
      const p = coords(v.point),
        da = distance(p, coords(v.a)),
        db = distance(p, coords(v.b)),
        name = da > db ? "B" : "A";
      return output(name, [
        step(`到 A 的距离 ${floatText(da)}，到 B 的距离 ${floatText(db)}。`, 87, 89, [da, db]),
        step(
          da === db ? "da > db 为假，等距进入 else，返回 A。" : `比较距离后返回 ${name}。`,
          da > db ? 90 : 92,
          da > db ? 91 : 93,
          ["A", "B"],
          [name === "A" ? 0 : 1],
        ),
      ]);
    },
    { status: "debug" },
  ),
  l4(
    "city-abstraction",
    "切换城市的数据表示",
    "课程测试在列表和字典之间切换。观察相同的选择器怎样读出同一组坐标。",
    95,
    178,
    [
      select("mode", "城市内部表示", ["列表", "字典"]),
      text("name", "城市名", "Berkeley", 30),
      text("point", "坐标", "37.87,112.26", 45),
    ],
    ({ mode, name, point }) => {
      const [lat, lon] = coords(point),
        dict = mode === "字典";
      const rep = dict ? `{'name': ${py(name)}, 'lat': ${lat}, 'lon': ${lon}}` : py([name, lat, lon]);
      return output(rep, [
        step(`切换为${mode}表示。`, 171, 178, [mode]),
        step(`构造 ${rep}。`, dict ? 130 : 132, dict ? 131 : 133, [name, lat, lon]),
        step(`经 get_lon 读出 ${lon}。`, dict ? 163 : 165, dict ? 164 : 166, [lon]),
      ]);
    },
    { status: "course" },
  ),
];

function sprout({ tree, leaves }) {
  assertTree(tree);
  const steps = [];
  function visit([label, ...children], path) {
    if (!children.length) {
      const sprouted = [label, ...leaves.map((x) => [x])];
      steps.push({
        ...step(
          `原叶 ${label} 长出 ${leaves.length} 个新叶${leaves.length ? " " + leaves.join("、") : ""}。`,
          161,
          162,
          [label, ...leaves],
          leaves.map((_, i) => i + 1),
        ),
        treePath: path,
        tree: sprouted,
      });
      return sprouted;
    }
    steps.push({
      ...step(
        `从 ${label} 进入原有的 ${children.length} 个分支。`,
        163,
        164,
        [label, ...children.map((x) => x[0])],
        [0],
      ),
      treePath: path,
    });
    const rebuilt = [label, ...children.map((c, i) => visit(c, [...path, i]))];
    steps.push({
      ...step(
        `用改好的子树重新构造节点 ${label}。`,
        164,
        164,
        [label, ...rebuilt.slice(1).map((x) => x[0])],
        [0],
      ),
      treePath: path,
      tree: rebuilt,
    });
    return rebuilt;
  }
  const result = visit(tree, []);
  return output(result, steps, [py(result)], [], { tree: result });
}
const lab05 = [
  l5(
    "insert-items",
    "在命中项后插入",
    "原位插入以后跨过新元素，因此插入的值即使命中也不会被重复处理。",
    4,
    39,
    [list("1 5 8 5 2 3"), number("before", "寻找的值", 5), number("after", "插入的值", 7)],
    ({ s, before, after }) => {
      const steps = [];
      let i = 0;
      while (i < s.length) {
        if (s[i] === before) {
          s.splice(i + 1, 0, after);
          steps.push(step(`在下标 ${i} 后插入 ${after}，下一次跨过刚插入的项。`, 33, 36, s, [i + 1]));
          i += 2;
        } else {
          steps.push(step(`下标 ${i} 的值不是 ${before}，继续。`, 37, 38, s, [i]));
          i++;
        }
      }
      steps.push(step("返回原地修改后的列表。", 39, 39, s));
      return output(s, steps);
    },
  ),
  l5(
    "group-by",
    "按函数值分组",
    "对每个数计算分组键，同一键下按原输入顺序追加。",
    42,
    59,
    [list("12 23 14 45"), select("fn", "分组键", ["整除 10", "平方", "奇偶"])],
    ({ s, fn }) => {
      const map = new Map(),
        steps = [];
      for (const v of s) {
        const key = fn === "整除 10" ? Math.floor(v / 10) : fn === "平方" ? v * v : ((v % 2) + 2) % 2;
        const old = map.has(key);
        if (!old) map.set(key, []);
        map.get(key).push(v);
        steps.push(
          step(
            `${v} 的键为 ${key}，${old ? "追加到" : "新建"}分组 ${py(map.get(key))}。`,
            old ? 54 : 57,
            old ? 56 : 58,
            [key, ...map.get(key)],
            [0],
          ),
        );
      }
      steps.push(step("返回按键归组的字典。", 59, 59, [...map.keys()]));
      return output(`{${[...map].map(([k, vs]) => `${k}: ${py(vs)}`).join(", ")}}`, steps);
    },
  ),
  l5(
    "count-occurrences",
    "数迭代器的前 n 项",
    "每次 next 恰好消耗一项，观察还剩哪些值没有读取。",
    62,
    89,
    [list("10 9 10 9 9 10 8"), number("n", "读取项数 n", 3, 0, 40), number("x", "寻找的值", 10)],
    ({ s, n, x }) => {
      let count = 0;
      const steps = [];
      for (let i = 0; i < n; i++) {
        if (i === s.length)
          return output("StopIteration", [
            ...steps,
            step("迭代器已经耗尽，next 抛出 StopIteration。", 85, 86),
          ]);
        if (s[i] === x) count++;
        steps.push(step(`消耗 ${s[i]}，累计命中 ${count} 次。`, 85, s[i] === x ? 88 : 87, s, [i]));
      }
      steps.push(step(`仍可继续读取 ${py(s.slice(n))}。`, 89, 89, s.slice(n)));
      return output(count, steps);
    },
  ),
  l5(
    "repeated",
    "寻找连续重复的值",
    "只读取到第一串达到 k 次的元素，迭代器停在这串的末尾。",
    92,
    123,
    [list("10 9 10 9 9 10 8 8 8"), number("k", "连续项数 k", 2, 2, 30)],
    ({ s, k }) => {
      const steps = [];
      let prev,
        count = 0;
      for (const [i, v] of s.entries()) {
        count = v === prev ? count + 1 : 1;
        prev = v;
        steps.push(step(`读到 ${v}，这一串连续 ${count} 项。`, 115, count > 1 ? 118 : 121, s, [i]));
        if (count === k)
          return output(v, [
            ...steps,
            step(`达到 ${k} 次，后续还剩 ${py(s.slice(i + 1))}。`, 122, 123, s.slice(i + 1)),
          ]);
      }
      return output("StopIteration", [...steps, step("迭代器耗尽，仍未出现所需长度。", 115, 116)]);
    },
  ),
  l5(
    "sprout-leaves",
    "给原来的叶子添叶",
    "访问原树的每个叶节点，为它长出指定的孩子，再将新子树接回父节点。",
    127,
    164,
    [
      structured("tree", "树 [根值, 子树, …]", "[1,[2],[3]]"),
      listField("leaves", "新叶标签", "4 5", 12),
    ],
    sprout,
    { action: "添叶" },
  ),
  l5(
    "partial-reverse",
    "原位反转列表尾部",
    "从 start 和最右端开始交换两个元素，再将左右指针各向内移动一次。",
    167,
    185,
    [list("1 2 3 4 5 6 7"), number("start", "起始下标", 2, 0, 64)],
    ({ s, start }) => {
      let left = start,
        right = s.length - 1;
      const steps = [];
      while (left < right) {
        [s[left], s[right]] = [s[right], s[left]];
        steps.push(
          step(`交换下标 ${left} 与 ${right}，随后指针向中间移动。`, 182, 185, s, [left, right]),
        );
        left++;
        right--;
      }
      if (!steps.length) steps.push(step("两个指针已经相遇或交错，直接结束。", 180, 182, s));
      return output(s, steps);
    },
  ),
];
const lab07 = [
  l7(
    "time-to-retire",
    "复利需要多少年",
    "按类属性给出的 2% 逐年计息，比较临时余额和目标金额，账户本金保持原值。",
    19,
    47,
    [
      number("balance", "初始余额", 10, 0.01, 1000000, true),
      number("goal", "目标余额", 11, 0.01, 1000000, true),
    ],
    ({ balance, goal }) => {
      let temp = balance,
        year = 0;
      const steps = [];
      while (temp < goal) {
        temp += temp * 0.02;
        year++;
        steps.push(
          step(
            `第 ${year} 年，临时余额为 ${Number(temp.toPrecision(11))}。`,
            44,
            46,
            [year, Number(temp.toPrecision(11))],
            [1],
          ),
        );
      }
      steps.push(step(`达到目标，原余额仍为 ${balance}。`, 47, 47, [year, balance]));
      return output(year, steps);
    },
  ),
  l7(
    "free-checking",
    "有两次免费取款的账户",
    "失败的取款也会占用免费次数。第三次开始加收 1，再由父类检查余额和单次取款上限。",
    26,
    86,
    [
      number("balance", "初始余额", 10, 0, 10000),
      listField("amounts", "依次取款金额", "2 2 2", 24, 0, 10000),
    ],
    ({ balance, amounts }) => {
      const steps = [],
        results = [];
      amounts.forEach((n, i) => {
        const amount = n + (i >= 2 ? 1 : 0);
        steps.push(
          step(
            i < 2
              ? `第 ${i + 1} 次取款免手续费，向父类请求 ${amount}。`
              : `第 ${i + 1} 次取款加收 1，向父类请求 ${amount}。`,
            82,
            i < 2 ? 84 : 86,
            [i + 1, n, amount],
            [2],
          ),
        );
        if (amount > balance) {
          results.push("Insufficient funds");
          steps.push(step("余额不足，仍已占用了这次取款。", 31, 32, [balance, amount]));
        } else if (amount > 10) {
          results.push("Can't withdraw that amount");
          steps.push(step("超过父类单次取款上限 10。", 33, 34, [balance, amount]));
        } else {
          balance -= amount;
          results.push(String(balance));
          steps.push(step(`扣款完成，返回余额 ${balance}。`, 35, 36, [balance], [0]));
        }
      });
      if (!steps.length) steps.push(step("新账户的取款次数为 0。", 77, 79, [balance, 0]));
      return output(results.length ? results.join(" → ") : `余额 ${balance}`, steps);
    },
  ),
  l7(
    "duplicate-link",
    "复制匹配的链表节点",
    "命中时保存原后继，插入新节点，再从原后继继续递归。",
    88,
    111,
    [list("5 4 5"), number("val", "复制的值", 5)],
    ({ s, val }) => {
      const steps = [];
      let i = 0;
      while (i < s.length) {
        if (s[i] === val) {
          s.splice(i + 1, 0, val);
          steps.push(step(`在下标 ${i} 后接一份 ${val}，递归跳过新节点。`, 106, 109, s, [i, i + 1]));
          i += 2;
        } else {
          steps.push(step("当前 first 不匹配，移到 rest。", 110, 111, s, [i]));
          i++;
        }
      }
      steps.push(step("到达空链表，递归结束。", 104, 105, s));
      return output(linkRepr(s), steps);
    },
  ),
];

export default { lab00, lab01, lab02, lab03, lab04, lab05, lab07 };
