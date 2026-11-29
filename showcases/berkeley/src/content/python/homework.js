import {
  exercise,
  number,
  text,
  select,
  func,
  applyFn,
  structured,
  listField,
  requireInput,
  py,
  step,
  output,
  assertTree,
  linkRepr,
} from "./shared.js";

const item =
  (key) =>
  (...args) =>
    exercise(key, ...args);
const h1 = item("hw01"),
  h2 = item("hw02"),
  h3 = item("hw03"),
  h4 = item("hw04"),
  h6 = item("hw06"),
  h7 = item("hw07");
const digits = (value) => number("n", "非负整数 n", value, 0, Number.MAX_SAFE_INTEGER);
const todo = { status: "todo" };

const hw01 = [
  h1(
    "a-plus-abs-b",
    "算术函数选择",
    "跟踪 f 被赋予的值，再看看执行 f(a, b) 时 Python 怎样报错。",
    3,
    19,
    [number("a", "整数 a", 2), number("b", "整数 b", -3)],
    ({ a, b }) => {
      const pair = `(${a}, ${b < 0 ? -b : b})`;
      return output("TypeError: 'tuple' object is not callable", [
        step(`b = ${b}，把元组 ${pair} 赋给 f。`, b < 0 ? 15 : 17, b < 0 ? 16 : 18, [pair], [0]),
        step("运行到 f(a, b)，元组没有调用操作，产生 TypeError。", 19, 19, ["f", pair], [1]),
      ]);
    },
    { status: "debug", action: "定位错误" },
  ),
  h1(
    "two-of-three",
    "较小两数的平方和",
    "课程例子 (10, 2, 8) 应得到 68。当前 return 引用了未定义的占位名称 _____。",
    32,
    47,
    [],
    null,
    todo,
  ),
  h1(
    "largest-factor",
    "最大真因子",
    "课程例子要求 15 返回 5、13 返回 1。函数体只有占位字符串，实际返回 None。",
    60,
    70,
    [],
    null,
    todo,
  ),
  h1(
    "hailstone",
    "冰雹序列",
    "从 10 出发的课程样例会经过 5、16、8、4、2、1，长度为 7。提交尚未填写循环或递归。",
    73,
    92,
    [],
    null,
    todo,
  ),
  h1(
    "abs-syntax",
    "课程检查 · 固定返回语句",
    "测试提取 return 语句的文字。这个检查只核对书写格式，实际调用的异常可在算术函数选择题中定位。",
    21,
    29,
    [],
    () =>
      output("['return f(a, b)']", [
        step("在函数源码中提取以 return 开头的语句。", 25, 26, ["return f(a, b)"]),
        step("与课程规定的这一行文本相符。", 27, 27, ["return f(a, b)"]),
      ]),
    { status: "course", action: "核对格式" },
  ),
  h1(
    "two-syntax",
    "课程检查 · 函数体结构",
    "课程用 AST 检查表达式文档串和单条 return。即便返回的名称尚未定义，结构仍可符合检查。",
    49,
    57,
    [],
    () =>
      output("['Expr', 'Return']", [
        step("按语法树读取 two_of_three 的函数体节点类型。", 53, 54, ["Expr", "Return"]),
        step("节点序列与课程的结构要求相符。", 55, 55, ["Expr", "Return"]),
      ]),
    { status: "course", action: "查看节点" },
  ),
];

const termFields = () => [number("n", "项数 n", 3, 0, 24), func("term", "每一项的函数")];
function fold(values, mode, initial, line, last, delegated) {
  const steps = [];
  let total = BigInt(initial);
  if (delegated)
    steps.push(
      step(`把初值 ${initial} 和${mode}函数传入 accumulate。`, delegated, delegated, [initial, mode]),
    );
  for (let i = 1; i <= values.n; i++) {
    const v = applyFn(values.term, BigInt(i)),
      old = total;
    total = mode === "相乘" ? total * v : total + v + (mode === "相加再加一" ? 1n : 0n);
    steps.push(
      step(`第 ${i} 项是 ${v}，${old} 与它${mode}得到 ${total}。`, line, line, [i, v, total], [2]),
    );
  }
  steps.push(step(`返回累积值 ${total}。`, last, last, [total], [0]));
  return output(total, steps);
}
const hw02 = [
  h2("product", "逐项连乘", "指定 term，从 1 开始逐项乘入 term(i)。", 15, 38, termFields(), (v) =>
    fold(v, "相乘", 1, 37, 38),
  ),
  h2(
    "accumulate",
    "通用累积器",
    "改变合并函数和初值，观察同一列数怎样得到不同的累积结果。",
    41,
    64,
    [
      ...termFields(),
      select("fuse", "合并函数", ["相加", "相乘", "相加再加一"]),
      number("start", "初值", 2),
    ],
    (v) => fold(v, v.fuse, v.start, 63, 64),
  ),
  h2(
    "summation-using-accumulate",
    "用 accumulate 求和",
    "求和函数把 add 和初值 0 传给同一份累积实现。",
    61,
    79,
    termFields(),
    (v) => fold(v, "相加", 0, 63, 64, 79),
  ),
  h2(
    "product-using-accumulate",
    "用 accumulate 求积",
    "求积函数把 mul 和初值 1 交给累积器。",
    61,
    94,
    termFields(),
    (v) => fold(v, "相乘", 1, 63, 64, 94),
  ),
  h2(
    "make-repeater",
    "重复应用函数",
    "闭包保存重复次数，前一次调用的结果会成为下一次的输入。",
    97,
    115,
    [func("fn", "函数", "加一"), number("n", "重复次数", 3, 0, 24), number("x", "初值", 5)],
    ({ fn, n, x }) => {
      const steps = [];
      let value = BigInt(x);
      for (let i = 0; i < n; i++) {
        const old = value;
        value = applyFn(fn, value);
        steps.push(step(`第 ${i + 1} 次${fn}，${old} 变为 ${value}。`, 112, 113, [old, value], [1]));
      }
      steps.push(step(`返回 ${value}。`, 114, 114, [value]));
      return output(value, steps);
    },
  ),
];

function digitWalk(n, kind) {
  const steps = [],
    additions = [];
  let current = n;
  while (true) {
    const digit = current % 10,
      next = Math.floor(current / 10);
    if (kind === "eight") {
      if (digit === 8) {
        steps.push(
          step(
            `${current} 的末位是 8，记 1 次，递归处理 ${next}。`,
            31,
            32,
            [current, digit, next],
            [1],
          ),
        );
        additions.push(1);
      } else if (current < 10) {
        steps.push(step(`${current} 是一位数且不等于 8，当前调用返回 0。`, 33, 34, [current, 0], [1]));
        break;
      } else {
        steps.push(
          step(`${current} 的末位是 ${digit}，递归处理 ${next}。`, 35, 36, [current, digit, next], [2]),
        );
        additions.push(0);
      }
    } else {
      if (current < 10) {
        steps.push(step(`只剩一位 ${current}，相邻数位差为 0。`, 59, 60, [current, 0]));
        break;
      }
      const distance = Math.abs(digit - (next % 10));
      additions.push(distance);
      steps.push(
        step(
          `比较 ${next % 10} 和 ${digit}，差值 ${distance} 加到子调用结果上。`,
          61,
          62,
          [next % 10, digit, distance],
          [2],
        ),
      );
    }
    current = next;
  }
  let sum = 0;
  while (additions.length) {
    const add = additions.pop();
    sum += add;
    steps.push(
      step(
        `返回上一层，${add ? `加上 ${add}` : "沿用子调用的值"}，得到 ${sum}。`,
        kind === "eight" ? (add ? 32 : 36) : 62,
        kind === "eight" ? (add ? 32 : 36) : 62,
        [sum],
        [0],
      ),
    );
  }
  return output(sum, steps);
}

function coins({ total, branch }) {
  const denominations = [25, 10, 5, 1];
  const cache = new Map();
  function ways(t, k) {
    if (t === 0) return 1;
    if (t < 0 || k === denominations.length) return 0;
    const key = `${t},${k}`;
    if (!cache.has(key)) cache.set(key, ways(t, k + 1) + ways(t - denominations[k], k));
    return cache.get(key);
  }
  const result = ways(total, 0),
    steps = [];
  let t = total,
    k = 0;
  while (t > 0 && k < denominations.length) {
    const coin = denominations[k],
      without = ways(t, k + 1),
      withCoin = ways(t - coin, k);
    steps.push(
      step(`余额 ${t}，跳过 ${coin} 分币，这一支有 ${without} 种。`, 152, 152, [t, coin, without], [2]),
    );
    steps.push(
      step(
        `用一枚 ${coin} 分币，余额 ${t - coin}，这一支有 ${withCoin} 种。`,
        153,
        153,
        [t - coin, coin, withCoin],
        [2],
      ),
    );
    steps.push(
      step(
        `本层合计 ${without} + ${withCoin} = ${without + withCoin}。`,
        154,
        154,
        [without, withCoin, without + withCoin],
        [2],
      ),
    );
    if (branch === "沿用币分支") t -= coin;
    else k++;
  }
  const line = t === 0 ? 146 : t < 0 ? 148 : 150;
  steps.push(
    step(
      t === 0
        ? "余额正好为 0，这条路径计为一种。"
        : t < 0
          ? "余额小于 0，这条路径计为零种。"
          : "面额已用尽，这条路径计为零种。",
      line,
      line + 1,
      [t, ways(t, k)],
    ),
  );
  return output(result, steps);
}

const hw03 = [
  h3(
    "num-eights",
    "递归数 8",
    "从个位往左拆开 n。末位是 8 就贡献 1，随后沿调用栈加回总数。",
    7,
    36,
    [digits(808)],
    ({ n }) => digitWalk(n, "eight"),
  ),
  h3(
    "digit-distance",
    "相邻数位的距离",
    "每次取个位与十位的差的绝对值，再删去个位继续。",
    39,
    62,
    [digits(314)],
    ({ n }) => digitWalk(n, "distance"),
  ),
  h3(
    "interleaved-sum",
    "奇偶交替求和",
    "每次处理一对相邻项，奇数和偶数分别使用各自的函数。",
    64,
    91,
    [number("n", "最后一项 n", 5, 0, 40), func("odd", "奇数项", "恒等"), func("even", "偶数项", "平方")],
    ({ n, odd, even }) => {
      const steps = [];
      let sum = 0,
        k = 1;
      for (; k < n; k += 2) {
        const a = applyFn(odd, k),
          b = applyFn(even, k + 1);
        sum += a + b;
        steps.push(
          step(
            `奇数 ${k} 得 ${a}，偶数 ${k + 1} 得 ${b}，继续处理 ${k + 2}。`,
            89,
            90,
            [k, k + 1, a + b],
            [2],
          ),
        );
      }
      if (k === n) {
        const last = applyFn(odd, k);
        sum += last;
        steps.push(step(`只剩奇数项 ${k}，返回 ${last}。`, 87, 88, [last]));
      } else steps.push(step(`起点 ${k} 已大于 ${n}，返回 0。`, 85, 86, [0]));
      return output(sum, steps, [sum], [0]);
    },
  ),
  h3(
    "count-coins",
    "硬币换零",
    "从 25 分币开始，将问题拆成「跳过这枚」和「至少用一枚」。选择一支看下去。",
    127,
    155,
    [
      number("total", "总金额（分）", 15, 0, 250),
      select("branch", "继续查看", ["沿跳过分支", "沿用币分支"]),
    ],
    coins,
  ),
  h3(
    "move-stack",
    "汉诺塔",
    "保留了起点和终点的断言。课程例子要求移动两片圆盘时打印三步，当前函数尚未填写移动过程。",
    161,
    189,
    [],
    null,
    todo,
  ),
  h3(
    "anonymous-factorial",
    "匿名阶乘",
    "课程希望返回可调用的阶乘函数。当前实现只返回占位字符串 YOUR_EXPRESSION_HERE。",
    194,
    205,
    [],
    null,
    todo,
  ),
];

function deepMap({ data, fn }, linked) {
  const steps = [];
  function visit(group, path) {
    group.forEach((element, i) => {
      const where = `${path}[${i}]`;
      if (Array.isArray(element)) {
        steps.push(
          step(
            `进入 ${where} 的嵌套${linked ? "链表" : "列表"}。`,
            linked ? 131 : 25,
            linked ? 132 : 26,
            [where, py(element)],
          ),
        );
        visit(element, where);
      } else {
        group[i] = applyFn(fn, element);
        steps.push(
          step(
            `原位改写 ${where}，${element} 变为 ${group[i]}。`,
            linked ? 133 : 27,
            linked ? 134 : 28,
            [where, element, group[i]],
            [2],
          ),
        );
      }
    });
  }
  visit(data, linked ? "lnk" : "s");
  if (!steps.length) steps.push(step("输入为空，结束遍历。", linked ? 129 : 24, linked ? 130 : 24));
  return output(linked ? linkRepr(data) : data, steps);
}
function branchField(key, label, value) {
  const field = structured(key, label, `[${value}]`);
  return {
    ...text(key, label, String(value)),
    parse: (raw) => {
      const values = field.parse(`[${raw}]`);
      requireInput(values.length === 1, "每根悬臂的末端只接受一个质量或一套悬挂系统。");
      const [branch] = values;
      function valid(b) {
        if (typeof b === "number") return b > 0;
        return (
          Array.isArray(b) &&
          b.length === 2 &&
          b.every(
            (arm) =>
              Array.isArray(arm) &&
              arm.length === 2 &&
              typeof arm[0] === "number" &&
              arm[0] > 0 &&
              valid(arm[1]),
          )
        );
      }
      requireInput(valid(branch), "末端可填正质量，或填 [[左臂长, 左末端], [右臂长, 右末端]]。");
      return branch;
    },
  };
}
const mobileFields = () => [
  number("leftLen", "左臂长", 1, 0.01, 1000, true),
  branchField("left", "左末端（质量或悬挂系统）", 2),
  number("rightLen", "右臂长", 2, 0.01, 1000, true),
  branchField("right", "右末端（质量或悬挂系统）", 1),
];
function mobileRun({ leftLen, left, rightLen, right }, balance) {
  const root = [
      [leftLen, left],
      [rightLen, right],
    ],
    steps = [];
  function weight(m, path, show) {
    if (typeof m === "number") {
      if (show) steps.push(step(`${path}是质量 ${m} 的行星。`, 108, 109, [path, m]));
      return m;
    }
    const a = weight(m[0][1], `${path}·左`, show),
      b = weight(m[1][1], `${path}·右`, show);
    if (show)
      steps.push(step(`${path}的两端质量相加，${a} + ${b} = ${a + b}。`, 111, 112, [a, b, a + b], [2]));
    return a + b;
  }
  function balanced(m, path) {
    if (typeof m === "number") {
      steps.push(step(`${path}是行星，返回 True。`, 135, 136, [path, m]));
      return true;
    }
    const a = m[0][0] * weight(m[0][1], "", false),
      b = m[1][0] * weight(m[1][1], "", false);
    steps.push(step(`${path}左端力矩为 ${a}，右端为 ${b}。`, 138, 140, [a, b], [0, 1]));
    steps.push(
      step(a === b ? "两侧力矩相等，继续检查左右子系统。" : "两侧力矩不同，短路返回 False。", 141, 141, [
        a,
        b,
      ]),
    );
    return a === b && balanced(m[0][1], `${path}·左`) && balanced(m[1][1], `${path}·右`);
  }
  return output(balance ? balanced(root, "根") : weight(root, "根", true), steps);
}
const hw04 = [
  h4(
    "deep-map",
    "嵌套列表原位映射",
    "列表项继续向下遍历，数值项在原位置应用函数。",
    1,
    28,
    [structured("data", "嵌套数列（JSON）", "[1,2,[3,[4],5],6]"), func("fn", "映射函数")],
    (v) => deepMap(v, false),
  ),
  h4(
    "planet",
    "构造行星",
    "把正质量装入带有 planet 标记的列表，零质量触发构造断言。",
    72,
    76,
    [number("mass", "行星质量", 2, 0, 10000, true)],
    ({ mass }) =>
      mass > 0
        ? output(["planet", mass], [step(`创建质量为 ${mass} 的行星。`, 74, 76, ["planet", mass], [1])])
        : output("AssertionError", [step("质量须大于 0。", 74)]),
  ),
  h4(
    "mass",
    "读取行星质量",
    "选择器先核对对象标记，再取出第二项中的质量。",
    78,
    86,
    [number("mass", "存入的质量", 6, 0.01, 10000, true)],
    ({ mass }) =>
      output(mass, [
        step("对象带有 'planet' 标记。", 80, 80, ["planet", mass], [0]),
        step(`返回下标 1 的值 ${mass}。`, 82, 82, ["planet", mass], [1]),
      ]),
  ),
  h4(
    "total-mass",
    "悬挂系统的总质量",
    "课程提供这段递归，用它检验本题填写的 planet 和 mass。两端各自可以再挂一套悬挂系统。",
    97,
    112,
    mobileFields(),
    (v) => mobileRun(v, false),
    { status: "course" },
  ),
  h4(
    "balanced",
    "比较左右力矩",
    "分别计算臂长乘质量。当根的力矩相同，才会递归检查两端。",
    114,
    141,
    mobileFields(),
    (v) => mobileRun(v, true),
  ),
  h4(
    "max-path-sum",
    "根到叶的最大路径和",
    "每个分叉只留下最大的子路径和，叶子只返回自己的值。",
    146,
    159,
    [structured("tree", "树 [根值, 子树, …]", "[1,[5,[1],[3]],[10]]")],
    ({ tree }) => {
      assertTree(tree);
      const steps = [];
      function walk([label, ...branches]) {
        if (!branches.length) {
          steps.push(step(`叶子 ${label} 直接返回自身。`, 156, 157, [label]));
          return label;
        }
        const values = branches.map(walk),
          best = Math.max(...values);
        steps.push(
          step(
            `节点 ${label} 取最大子路径 ${best}，返回 ${label + best}。`,
            158,
            159,
            [label, ...values],
            [values.indexOf(best) + 1],
          ),
        );
        return label + best;
      }
      return output(walk(tree), steps);
    },
  ),
];

function vend({ name, price, commands }) {
  requireInput(name.trim().length > 0, "请填写商品名。");
  const actions = commands.trim().split(/\n/u);
  requireInput(actions.length <= 24, "一次最多可放入 24 个动作。");
  let stock = 0,
    balance = 0,
    message = "";
  const steps = [];
  for (const command of actions) {
    const parts = command.trim().split(/\s+/u);
    const [verb, qty] = parts,
      n = Number(qty);
    const arg = ["补货", "投币", "restock", "add_funds"].includes(verb);
    requireInput(
      arg
        ? parts.length === 2 && Number.isSafeInteger(n) && n >= 0 && n <= 10000
        : ["出货", "vend"].includes(verb) && parts.length === 1,
      "每行可写「补货 1」「投币 5」或「出货」。数量须为 0 至 10000 的整数。",
    );
    let first, last;
    if (verb === "补货" || verb === "restock") {
      stock += n;
      message = `Current ${name} stock: ${stock}`;
      [first, last] = [57, 59];
    } else if (verb === "投币" || verb === "add_funds") {
      if (!stock) {
        message = `Nothing left to vend. Please restock. Here is your $${n}.`;
        [first, last] = [62, 63];
      } else {
        balance += n;
        message = `Current balance: $${balance}`;
        [first, last] = [64, 66];
      }
    } else if (!stock) {
      message = "Nothing left to vend. Please restock.";
      [first, last] = [69, 70];
    } else if (balance < price) {
      message = `Please add $${price - balance} more funds.`;
      [first, last] = [71, 72];
    } else {
      stock--;
      balance -= price;
      message = balance ? `Here is your ${name} and $${balance} change.` : `Here is your ${name}.`;
      [first, last] = balance ? [74, 81] : [74, 77];
      balance = 0;
    }
    steps.push(
      step(`${command.trim()} → ${message}`, first, last, [`库存 ${stock}`, `余额 $${balance}`], [0, 1]),
    );
  }
  return output(`${message}  库存 ${stock}，余额 $${balance}`, steps, [], [], {
    initial: { result: `${name} 单价 $${price}，等待第一条操作。`, cells: ["库存 0", "余额 $0"] },
  });
}
const hw06 = [
  h6(
    "vending-machine",
    "自动售货机",
    "调整商品、单价和操作顺序，查看每次补货、投币与出货后的库存和余额。",
    13,
    81,
    [
      text("name", "商品", "candy", 30),
      number("price", "单价", 3, 1, 1000),
      text("commands", "操作（每行一个）", "补货 1\n投币 5\n出货", 400, true),
    ],
    vend,
    { action: "操作售货机" },
  ),
  h6(
    "store-digits",
    "把数位存为链表",
    "反复取个位，每取出一位就在已有链表前接一个新节点。",
    85,
    107,
    [digits(2450)],
    ({ n }) => {
      const cells = [],
        steps = [];
      while (n > 0) {
        const d = n % 10;
        cells.unshift(d);
        n = Math.floor(n / 10);
        steps.push(step(`把 ${d} 接到表头，剩余整数为 ${n}。`, 104, 106, cells, [0]));
      }
      steps.push(step(`返回 ${linkRepr(cells)}。`, 107, 107, cells));
      return output(linkRepr(cells), steps);
    },
  ),
  h6(
    "deep-map-mut",
    "嵌套链表原位映射",
    "如果 first 也是链表就进入子链，遇到数值只修改节点的 first。",
    109,
    135,
    [structured("data", "链表值（嵌套 JSON）", "[3,[4],5,6]"), func("fn", "映射函数")],
    (v) => {
      const typedLink = (a) => a.every((x) => !Array.isArray(x) || (x.length > 0 && typedLink(x)));
      requireInput(typedLink(v.data), "内层链表须含至少一个数值，外层可以为空。");
      return deepMap(v, true);
    },
  ),
  h6(
    "two-list",
    "按次数构造链表",
    "从两张输入表的末尾弹出值和次数，再逐个把新节点接到表头。",
    137,
    162,
    [
      listField("vals", "值（空格分隔）", "1 3 2", 16),
      listField("counts", "各值的重复次数", "2 2 1", 16, 1, 16),
    ],
    ({ vals, counts }) => {
      requireInput(
        counts.length === vals.length && counts.length > 0 && counts.reduce((a, b) => a + b, 0) <= 60,
        "两张表须等长且至少一项，生成的链表最多 60 个节点。",
      );
      const result = [],
        steps = [];
      while (counts.length) {
        const n = counts.pop(),
          val = vals.pop();
        steps.push(step(`从输入表尾弹出 ${val} 和次数 ${n}。`, 157, 159, [val, n]));
        for (let i = 0; i < n; i++) {
          result.unshift(val);
          steps.push(step(`在表头接入 ${val}。`, 160, 161, result, [0]));
        }
      }
      return output(linkRepr(result), steps);
    },
  ),
  h6(
    "midsem-survey",
    "期中问卷回执",
    "课程用 SHA-224 核对问卷口令，提交里的 passphrase 仍为占位文本。",
    1,
    10,
    [],
    null,
    todo,
  ),
];
hw06[0].advanceAction = true;

function schemeList(raw) {
  let value = raw.trim().replace(/^'\s*(?=\()/u, "");
  if (!value.startsWith("(")) value = `(${value})`;
  const tokens = value.match(/\s+|"(?:\\.|[^"\\])*"|[()']|[^\s()"']+/gu) || [];
  requireInput(tokens.join("") === value, "请检查字符串引号是否成对。");
  const atoms = tokens.filter((token) => !/^\s+$/u.test(token));
  let pos = 0;
  function read(depth) {
    requireInput(depth < 15 && pos < atoms.length, "请填写括号成对的正规表，最多嵌套 14 层。");
    const atom = atoms[pos++];
    if (atom === "'") return ["quote", read(depth + 1)];
    if (atom !== "(") {
      requireInput(atom !== ")" && atom !== ".", "请使用正规表，检查右括号和点号。");
      return atom;
    }
    const list = [];
    while (atoms[pos] !== ")") list.push(read(depth + 1));
    pos++;
    return list;
  }
  const list = read(0);
  requireInput(pos === atoms.length && Array.isArray(list), "每次可输入一个 Scheme 表。");
  const display = (atom) => (Array.isArray(atom) ? `(${atom.map(display).join(" ")})` : atom);
  return list.map(display);
}

const hw07 = [
  h7(
    "cddr",
    "cddr · 连续取尾",
    "单独读取仓库中已写好的 Scheme 表达式，两次 cdr 依次去掉前两项。",
    12,
    12,
    [text("items", "表中元素（空格分隔）", "a b c", 160)],
    ({ items }) => {
      const data = schemeList(items),
        steps = [];
      for (let i = 0; i < 2; i++) {
        if (!data.length)
          return output("SchemeError · cdr 的参数为空表", [
            ...steps,
            step("空表没有可取的尾部。", 12, 12, ["()"]),
          ]);
        const prior = data.shift();
        steps.push(step(`第 ${i + 1} 次取尾，去掉 ${prior}。`, 12, 12, data));
      }
      return output(`(${data.join(" ")})`, steps);
    },
    { status: "course", action: "取两次尾" },
  ),
  h7(
    "pow",
    "pow · 整数幂",
    "函数返回占位符号 YOUR-CODE-HERE。下一行的 cond 独立在函数定义之外。",
    3,
    4,
    [],
    null,
    todo,
  ),
  h7(
    "repeatedly-cube",
    "repeatedly-cube · 反复立方",
    "单独阅读这个定义，零次时返回 x。递归的 let 绑定仍为空，课程例子期望两次立方把 2 变为 512。",
    6,
    10,
    [number("n", "立方次数", 0, 0, 8), number("x", "初值 x", 2)],
    ({ n, x }) =>
      n === 0
        ? output(x, [step("zero? 成立，直接返回传入的 x。", 7, 8, [n, x], [1])])
        : output("待补 · let 绑定仍为占位", [
            step("n 非零，进入 let 分支，绑定表达式尚未填写。", 7, 10, [n, x, "_________________"], [2]),
          ]),
    { status: "partial", action: "查看分支" },
  ),
  h7(
    "cadr",
    "cadr · 取第二项",
    "定义仍引用占位符号。对 (a b c) 的课程练习要求取出 b。",
    14,
    14,
    [],
    null,
    todo,
  ),
  h7(
    "caddr",
    "caddr · 取第三项",
    "定义仍引用占位符号。对 (a b c) 的课程练习要求取出 c。",
    16,
    16,
    [],
    null,
    todo,
  ),
  h7(
    "scheme-square",
    "square · 平方辅助函数",
    "文件开头给出乘法辅助表达式，将传入的同一个数相乘。",
    1,
    1,
    [number("n", "整数 n", 5)],
    ({ n }) => output(n * n, [step(`(* ${n} ${n}) 得到 ${n * n}。`, 1, 1, [n, n, n * n], [2])]),
    { status: "course" },
  ),
  h7(
    "stutter",
    "附档 · 字符重复",
    "tests 目录里另存了一段 Python 函数。每个字符连续追加两遍。",
    1,
    6,
    [text("s", "字符串", "ab", 40)],
    ({ s }) => {
      let result = "";
      const steps = [];
      for (const ch of s) {
        result += ch + ch;
        steps.push(
          step(
            `连续两次追加 ${py(ch)}。`,
            3,
            5,
            [...result],
            [Math.max(0, [...result].length - 2), [...result].length - 1],
          ),
        );
      }
      steps.push(step(`返回 ${py(result)}。`, 6, 6, [result]));
      return output(py(result), steps);
    },
    { path: "hw/hw07/tests/Untitled-1.py" },
  ),
];

export default { hw01, hw02, hw03, hw04, hw06, hw07 };
