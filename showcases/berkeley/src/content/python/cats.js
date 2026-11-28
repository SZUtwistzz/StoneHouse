import {
  exercise,
  text,
  number,
  select,
  structured,
  requireInput,
  words,
  py,
  floatText,
  step,
  output,
} from "./shared.js";

const item = (...args) => exercise("cats", ...args);
const typed = (val = "ct", size = 32) => text("typed", "输入词", val, size);
const target = (val = "cat", size = 32) => text("target", "目标词", val, size);
const budget = (value = 2) => number("limit", "编辑上限", value, 0, 12);

function editTable(left, right, full) {
  const memo = new Map();
  function distance(i, j, limit) {
    const key = `${i}/${j}/${limit}`;
    if (memo.has(key)) return memo.get(key);
    let value;
    if (limit < 0) value = limit + 1;
    else if (i === left.length) value = right.length - j;
    else if (j === right.length) value = left.length - i;
    else if (left[i] === right[j]) value = distance(i + 1, j + 1, limit);
    else if (full)
      value =
        1 +
        Math.min(
          distance(i, j + 1, limit - 1),
          distance(i + 1, j, limit - 1),
          distance(i + 1, j + 1, limit - 1),
        );
    else value = 1 + distance(i + 1, j + 1, limit - 1);
    memo.set(key, value);
    return value;
  }
  return distance;
}

function editDistance({ typed, target, limit }) {
  const a = [...typed],
    b = [...target];
  const distance = editTable(a, b, true);
  const result = distance(0, 0, limit);
  const frames = [];
  const steps = [],
    left = [],
    right = [],
    ops = [];
  let i = 0,
    j = 0,
    remaining = limit;
  const suffix = (letters, from) => letters.slice(from).join("");
  function trace(label, first, last, x, y, cap) {
    const input = suffix(a, x),
      goal = suffix(b, y);
    steps.push({
      ...step(label, first, last, [input || "∅", goal || "∅", `上限 ${cap}`], [0, 1]),
      typed: input,
      target: goal,
      remaining: cap,
    });
  }
  function align(l, r, op) {
    left.push(l);
    right.push(r);
    ops.push(op);
  }
  // Sibling call results are grouped by the three actual call sites. Descend
  // along the first minimum in Python's add/remove/substitute evaluation order.
  while (true) {
    if (remaining < 0) {
      trace(`上限降至 ${remaining}，这一支返回 ${remaining + 1}。`, 250, 253, i, j, remaining);
      break;
    }
    if (i === a.length) {
      trace(`输入词已读完，返回目标剩余的 ${b.length - j} 个字符。`, 256, 257, i, j, remaining);
      while (j < b.length) align("", b[j++], "insert");
      break;
    }
    if (j === b.length) {
      trace(`目标词已读完，返回输入剩余的 ${a.length - i} 个字符。`, 258, 259, i, j, remaining);
      while (i < a.length) align(a[i++], "", "delete");
      break;
    }
    if (a[i] === b[j]) {
      const first = a[i];
      frames.push({ i, j, remaining, cost: 0 });
      align(a[i++], b[j++], "match");
      trace(
        `首字符 ${py(first)} 相同，递归比较两个后缀，编辑上限仍为 ${remaining}。`,
        260,
        263,
        i,
        j,
        remaining,
      );
      continue;
    }
    const next = remaining - 1;
    const add = distance(i, j + 1, next);
    trace(`尝试插入 ${py(b[j])}，目标前进一格，子调用返回 ${add}。`, 266, 266, i, j + 1, next);
    const remove = distance(i + 1, j, next);
    trace(`尝试删除 ${py(a[i])}，输入前进一格，子调用返回 ${remove}。`, 267, 267, i + 1, j, next);
    const substitute = distance(i + 1, j + 1, next);
    trace(
      `尝试把 ${py(a[i])} 换成 ${py(b[j])}，子调用返回 ${substitute}。`,
      268,
      268,
      i + 1,
      j + 1,
      next,
    );
    const least = Math.min(add, remove, substitute);
    const choice = least === add ? "插入" : least === remove ? "删除" : "替换";
    frames.push({ i, j, remaining, cost: 1 });
    trace(
      `本层取 1 + min(${add}, ${remove}, ${substitute}) = ${least + 1}。沿${choice}分支查看子调用。`,
      271,
      271,
      i,
      j,
      remaining,
    );
    if (least === add) align("", b[j++], "insert");
    else if (least === remove) align(a[i++], "", "delete");
    else align(a[i++], b[j++], "replace");
    remaining = next;
  }
  for (const frame of frames.reverse()) {
    const value = distance(frame.i, frame.j, frame.remaining);
    const line = frame.cost ? 271 : 263;
    const message = frame.cost
      ? `沿选中的分支回到这一层，本次编辑加 1，返回 ${value}。`
      : `匹配的首字符无需编辑，向上一层返回 ${value}。`;
    trace(message, line, line, frame.i, frame.j, frame.remaining);
  }
  const exceeded = result > limit;
  const cells = exceeded
    ? [typed || "∅", target || "∅", `上限 ${limit}`]
    : right.map((r, k) => r || `−${left[k]}`);
  const active = exceeded ? [] : ops.flatMap((op, k) => (op === "match" ? [] : [k]));
  return output(exceeded ? `${result}（超过上限 ${limit}）` : result, steps, cells, active, {
    distance: result,
    exceeded,
    alignment: exceeded ? null : { left, right, ops },
  });
}

function fixes({ typed, target, limit }) {
  const a = [...typed],
    b = [...target],
    steps = [];
  let i = 0,
    changed = 0,
    cap = limit;
  while (cap >= 0 && i < a.length && i < b.length) {
    const same = a[i] === b[i];
    if (!same) {
      changed++;
      cap--;
    }
    steps.push(
      step(
        same ? `${a[i]} 相同，跳过这一对。` : `${a[i]} 换为 ${b[i]}，剩余上限 ${cap}。`,
        same ? 224 : 222,
        same ? 225 : 223,
        [a[i], b[i], `替换 ${changed}`],
        [0, 1],
      ),
    );
    i++;
  }
  const tail = cap < 0 ? cap + 1 : i === a.length ? b.length - i : a.length - i;
  const line = cap < 0 ? 216 : i === a.length ? 218 : 220;
  steps.push(
    step(
      cap < 0 ? `超出上限，当前子调用返回 ${tail}。` : `一侧已空，剩余长度是 ${tail}。`,
      line,
      line + 1,
      [changed, tail],
    ),
  );
  const result = changed + tail;
  return output(result > limit ? `${result}（超过上限 ${limit}）` : result, steps);
}

const punctuation = /[!-/:-@[-`{-~]/gu;
const phases = [
  item(
    "pick",
    "01 · 挑选段落",
    "依次试过候选段落，从 0 开始数，返回第 k 个符合长度条件的段落。",
    13,
    42,
    [
      text("paras", "段落（每行一段）", "hi\nhow are you\nfine", 460, true),
      number("length", "允许的最大长度", 4, 0, 120),
      number("k", "匹配下标 k", 1, 0, 30),
    ],
    ({ paras, length, k }) => {
      const lines = paras.split("\n"),
        steps = [];
      let count = 0;
      for (const p of lines) {
        if ([...p].length <= length) {
          if (count === k) {
            steps.push(step(`读到第 ${k} 个匹配，返回 ${py(p)}。`, 35, 38, [p, `k = ${k}`], [0]));
            return output(py(p), steps);
          }
          steps.push(
            step(`${py(p)} 符合条件，把匹配计数推进到 ${count + 1}。`, 35, 39, [p, count + 1], [0]),
          );
          count++;
        } else steps.push(step(`${py(p)} 超过 ${length} 个字符，继续读取。`, 35, 36, [p], [0]));
      }
      steps.push(step("所有段落都已读完，返回空字符串。", 41, 41, ["''"]));
      return output("''", steps);
    },
  ),
  item(
    "about",
    "02 · 识别主题词",
    "先删去 ASCII 标点，再逐词比较。主题表沿用课程约定的小写形式。",
    45,
    70,
    [
      text("paragraph", "段落", "Nice pup!"),
      text("subject", "主题词（空格分隔）", "dog dogs pup puppy"),
    ],
    ({ paragraph, subject }) => {
      const terms = words(subject),
        steps = [];
      if (terms.some((w) => w !== w.toLowerCase()))
        return output("AssertionError: subjects should be lowercase.", [
          step("主题词含有大写字母，断言触发。", 58),
        ]);
      const list = words(paragraph.replace(punctuation, ""));
      steps.push(step("移除标点，再按空白分词。", 62, 63, list));
      for (const [i, w] of list.entries()) {
        const match = terms.includes(w.toLowerCase());
        steps.push(
          step(
            match ? `${py(w)} 命中主题词。` : `${py(w)} 与主题词均不相同。`,
            64,
            match ? 67 : 66,
            list,
            [i],
          ),
        );
        if (match) return output(true, steps);
      }
      steps.push(step("整段查找结束，返回 False。", 68));
      return output(false, steps);
    },
  ),
  item(
    "accuracy",
    "03 · 单词准确率",
    "按位置对照原文。大小写和标点参与比较，分母是已经输入的词数。",
    73,
    124,
    [text("typed", "打字记录", "Cute Dog!"), text("target", "原文", "Cute Dog.")],
    ({ typed, target }) => {
      const a = words(typed),
        b = words(target),
        steps = [];
      if (!a.length || !b.length) {
        const val = !a.length && !b.length ? 100 : 0;
        const first = !a.length && !b.length ? 108 : !b.length ? 104 : 106;
        return output(`${val}.0%`, [
          step(`输入 ${a.length} 词，原文 ${b.length} 词，命中空文本分支。`, first, first + 1, [
            a.length,
            b.length,
          ]),
        ]);
      }
      let count = 0;
      for (let i = 0; i < Math.min(a.length, b.length); i++) {
        if (a[i] === b[i]) count++;
        steps.push(
          step(
            `${py(a[i])} 与 ${py(b[i])}${a[i] === b[i] ? "相同" : "不同"}，累计 ${count} 词。`,
            110,
            a[i] === b[i] ? 112 : 111,
            a,
            [i],
          ),
        );
      }
      if (a.length > b.length)
        steps.push(
          step(
            "多出的词没有对应的原文下标，计数不再增加。",
            114,
            118,
            a,
            a.flatMap((_, i) => (i >= b.length ? [i] : [])),
          ),
        );
      steps.push(step(`以 ${count} 除以 ${a.length}，换算为百分数。`, 120, 120, [count, a.length]));
      return output(`${floatText((count / a.length) * 100)}%`, steps);
    },
  ),
  item(
    "wpm",
    "04 · 每分钟打字速度",
    "每 5 个字符折算为一个词，空格也占一个字符。",
    127,
    146,
    [
      text("typed", "打字记录", "hello friend hello buddy hello"),
      number("elapsed", "耗时（秒）", 15, 0, 3600, true),
    ],
    ({ typed, elapsed }) => {
      if (elapsed <= 0)
        return output("AssertionError: Elapsed time must be positive", [
          step("计时为零，断言触发。", 139),
        ]);
      const n = [...typed].length,
        groups = n / 5,
        mins = elapsed / 60;
      if (mins === 0)
        return output("ZeroDivisionError: float division by zero", [
          step("换算成分钟后，浮点数下溢为 0。", 144, 145),
        ]);
      return output(`${floatText(groups / mins)} WPM`, [
        step(`${n} 个字符折算为 ${groups} 个词。`, 142, 143, [n, groups]),
        step(`${elapsed} 秒等于 ${mins} 分钟，以词数除以分钟数。`, 144, 145, [groups, mins]),
      ]);
    },
  ),
  item(
    "autocorrect",
    "05 · 选择纠错候选",
    "按词表顺序比较差异，同分时保留先出现的词。超过上限就保留原输入。",
    154,
    190,
    [
      typed("hwllo"),
      text("choices", "候选词（空格分隔）", "hallo hello hill"),
      select("metric", "差异函数", ["编辑距离", "按位替换", "固定返回 10"]),
      budget(),
    ],
    ({ typed, choices, metric, limit }) => {
      const pool = words(choices),
        steps = [];
      if (pool.includes(typed))
        return output(py(typed), [
          step("输入词已经在词表中，直接返回。", 175, 176, pool, [pool.indexOf(typed)]),
        ]);
      if (!pool.length)
        return output("IndexError: list index out of range", [step("空词表没有第 0 项。", 178)]);
      let best = Infinity,
        chosen = pool[0];
      pool.forEach((w, i) => {
        const score =
          metric === "固定返回 10"
            ? 10
            : editTable([...typed], [...w], metric === "编辑距离")(0, 0, limit);
        const change = score < best;
        if (change) {
          best = score;
          chosen = w;
        }
        steps.push(
          step(
            `${py(w)} 的差异值是 ${score}，当前候选为 ${py(chosen)}。`,
            180,
            change ? 184 : 182,
            pool,
            [i],
          ),
        );
      });
      const outside = best > limit;
      steps.push(
        step(
          outside ? `${best} 超出 ${limit}，保留输入。` : `${best} 在上限以内，返回当前候选。`,
          outside ? 185 : 187,
          outside ? 186 : 188,
          [chosen, best, limit],
        ),
      );
      return output(py(outside ? typed : chosen), steps);
    },
  ),
  item(
    "feline-fixes",
    "06 · 按位修正",
    "对齐的位置每次只能替换一个字符，最后把剩余长度加进结果。",
    193,
    227,
    [typed("range"), target("rungs"), budget(3)],
    fixes,
  ),
  item(
    "minimum-mewtations",
    "07 · 递归纠错",
    "比较两个词，查看每层递归如何在插入、删除和替换之间取最小值。",
    235,
    272,
    [typed(), target(), budget()],
    editDistance,
    { action: "比较" },
  ),
  item(
    "final-diff",
    "加分 · 自定义差异函数",
    "此处保留了课程的 assert False。直接调用会在第 278 行触发 AssertionError。",
    275,
    280,
    [],
    null,
    { status: "todo" },
  ),
  item(
    "memoization",
    "加分 · 缓存与调用计数",
    "加分测试会检查 memoized 与 counted 的调用记录。这个提交中的递归函数直接调用自身，定义上没有这两个装饰器。",
    235,
    271,
    [],
    null,
    { status: "todo" },
  ),
  item(
    "report-progress",
    "08 · 多人进度",
    "遇到第一个错词就停下，将连续匹配词数除以原文长度，并查看交给上传回调的数据。",
    288,
    323,
    [
      text("typed", "打字记录", "how are you"),
      text("target", "原文", "how are you doing today"),
      number("user", "玩家 ID", 2, 0, 999),
    ],
    ({ typed, target, user }) => {
      const a = words(typed),
        b = words(target),
        steps = [];
      let count = 0;
      for (let i = 0; i < a.length; i++) {
        if (i >= b.length)
          return output("IndexError: list index out of range", [
            ...steps,
            step("输入比原文长，代码访问了越界下标。", 314, 315),
          ]);
        if (a[i] !== b[i]) {
          steps.push(step(`在 ${py(a[i])} 处首次不匹配，退出循环。`, 315, 316, a, [i]));
          break;
        }
        steps.push(step(`${py(a[i])} 匹配，连续命中 ${++count} 词。`, 314, 318, a, [i]));
      }
      if (!b.length)
        return output("ZeroDivisionError: division by zero", [
          ...steps,
          step("原文长度为 0，求比值时除零。", 319),
        ]);
      const progress = count / b.length;
      steps.push(
        step(`本地回调收到 {'id': ${user}, 'progress': ${floatText(progress)}}。`, 319, 322, [
          `ID ${user}`,
          progress,
        ]),
      );
      return output(floatText(progress), steps);
    },
  ),
];

function matchFields(timing) {
  return [
    text("words", "比赛词序（空格分隔）", timing ? "collar plush blush repute" : "Just have fun"),
    structured(
      "times",
      timing ? "每位玩家的时间戳（JSON）" : "每位玩家各词耗时（JSON）",
      timing ? "[[75,81,84,90,92],[19,29,35,36,38]]" : "[[5,1,3],[4,1,6]]",
    ),
  ];
}
function matchData(values, timing) {
  const list = words(values.words),
    rows = values.times;
  requireInput(
    rows.every((row) => Array.isArray(row) && row.every((x) => typeof x === "number")),
    "每位玩家须对应一组数值。",
  );
  const steps = [];
  if (!timing && rows.some((row) => row.length !== list.length))
    return output("AssertionError: There should be one word per time.", [
      step("课程 match 构造器检查每位玩家的记录长度。", 399, 402),
    ]);
  if (timing) {
    const times = rows.map((row, p) =>
      row.slice(1).map((v, i) => {
        const dt = v - row[i];
        steps.push(
          step(`玩家 ${p} 的第 ${i + 1} 词耗时 ${v} − ${row[i]} = ${dt}。`, 346, 350, row, [i, i + 1]),
        );
        return dt;
      }),
    );
    if (times.some((row) => row.length !== list.length))
      return output("AssertionError: There should be one word per time.", [
        ...steps,
        step("构造 match 时，每位玩家应有一个耗时对应一个词。", 351),
      ]);
    steps.push(step("把词序和逐词耗时交给 match。", 351, 351, times));
    return output(`{'words': ${py(list)}, 'times': ${py(times)}}`, steps);
  }
  const results = rows.map(() => []);
  for (let i = 0; i < list.length; i++) {
    if (!rows.length)
      return output("IndexError: list index out of range", [
        step("没有玩家，无法向第 0 组追加词。", 377, 381),
      ]);
    let who = 0;
    rows.forEach((row, p) => {
      if (row[i] < rows[who][i]) who = p;
    });
    results[who].push(list[i]);
    steps.push(
      step(
        `${py(list[i])} 归给玩家 ${who}，耗时 ${rows[who][i]}。并列时保留先比较的玩家。`,
        375,
        381,
        rows.map((r) => r[i]),
        [who],
      ),
    );
  }
  steps.push(step("返回按玩家归组的词表。", 382, 382, results));
  return output(results, steps);
}
phases.push(
  item(
    "time-per-word",
    "09 · 逐词计时",
    "相邻两次时间戳作差，按玩家保存每个词的耗时。",
    326,
    352,
    matchFields(true),
    (values) => matchData(values, true),
  ),
  item(
    "fastest-words",
    "10 · 最快输入者",
    "按词比较各位玩家的耗时，平局归给编号小的玩家。",
    355,
    382,
    matchFields(false),
    (values) => matchData(values, false),
  ),
);

export default phases;
