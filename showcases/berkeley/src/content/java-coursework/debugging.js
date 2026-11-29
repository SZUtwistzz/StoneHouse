import {
  choice,
  field,
  integer,
  integers,
  javaHash,
  javaRandom,
  number,
  output,
  shortText,
  site,
  source,
  step,
  task,
} from "./common.js";

const arithmetic = "lab01/src/Arithmetic.java";
const historical = "67caa5eef7f4a8402313e27476b18edf2b21d727";
const numbers = [number("a", "整数 a", 3), number("b", "整数 b", 4)];

export const lab01 = [
  task(
    "sum",
    "修正求和的运算符",
    "ready",
    [arithmetic, 17, 24],
    "同一组输入依次经过课程原式的乘法和作者改后的加法。上方注释仍保留 incorrectly，返回语句已经更新。",
    numbers,
    (v) => {
      const a = integer(v.a),
        b = integer(v.b),
        product = Math.imul(a, b),
        sum = (a + b) | 0;
      return output(
        "修正后的 sum = " + sum + "，课程原式得到 " + product + "。",
        [
          {
            ...step(
              22,
              22,
              "对照旧提交，原式 return a * b 得 " + product + "。",
              [a, "×", b, "=", product],
              [1],
            ),
            path: arithmetic,
            revision: historical,
            sourceLabel: "查看课程原式",
          },
          {
            ...step(
              22,
              23,
              "当前提交执行 return a + b，得到 " + sum + "。",
              [a, "+", b, "=", sum],
              [1, 4],
            ),
            sourceLabel: "查看修正后的加法",
          },
        ],
        [a, "+", b, "=", sum],
      );
    },
    {
      initialSource: { lines: [22, 23] },
      related: [
        source("修正前的课程原式", arithmetic, 21, 23, historical),
        source("课程加法测试", "lab01/tests/ArithmeticTest.java", 29, 35),
      ],
    },
  ),
  task(
    "product",
    "课程对照项 · 整数乘法",
    "course",
    [arithmetic, 8, 15],
    "product 是课程提供的对照方法。课程测试涵盖正负数与零。",
    numbers,
    (v) => {
      const a = integer(v.a),
        b = integer(v.b),
        p = Math.imul(a, b);
      return output(p, [
        step(13, 13, "两个参数分别为 " + a + "、" + b + "。", [a, b]),
        step(14, 14, "返回 Java int 乘积 " + p + "。", [a, "×", b, "=", p], [4]),
      ]);
    },
  ),
];

const bomb = "lab02/src/bomb/Bomb.java";
const answers = "lab02/src/bomb/BombMain.java";
const check = "lab02/tests/bomb/BombTest.java";
const passwordField = (value, label = "尝试的输入") => field("answer", label, value);
const lab02Refs = (a, b, c, d) => [
  source("作者提交的输入", answers, a, b),
  source("课程输出校验", check, c, d),
];
const submitted = (line, text, cells) => ({ ...step(line, line, text, cells), path: answers });
const phaseSource = (line, related) => ({
  initialSource: { path: answers, lines: [line, line], sourceLabel: "查看作者输入" },
  related,
});
const phaseOutput = (result, steps, cells) =>
  output(
    result,
    steps.map((s) => ({
      ...s,
      sourceLabel: s.path === answers ? "查看作者输入" : "查看课程校验",
    })),
    cells,
  );

function shuffleHash(word, seed) {
  const chars = String(javaHash(word)).split("");
  const next = javaRandom(seed);
  for (let i = 0; i < chars.length; i++) {
    const j = i + next(chars.length - i);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars;
}

export const lab02 = [
  task(
    "phase1",
    "第二关 · 逐节点校验链表",
    "ready",
    [bomb, 21, 52],
    "作者提交 0 → 9 → 3 → 0 → 8。修改一个节点，查看课程的 IntList.equals 会在哪个位置返回 false。",
    [passwordField("0, 9, 3, 0, 8", "链表节点")],
    (v) => {
      const actual = integers(v.answer),
        expected = shuffleHash("bye", 61833).map(Number);
      const steps = [
        submitted(
          17,
          "作者在 BombMain 中填写五个节点。下方从课程代码开始校验访客的输入。",
          [0, 9, 3, 0, 8],
        ),
        step(
          21,
          25,
          "对 bye 计算 Java 哈希 " + javaHash("bye") + "，以 61833 为种子打乱数字。",
          expected,
        ),
        step(27, 32, "从尾向前建链，表头遍历顺序为 " + expected.join(" → ") + "。", expected),
      ];
      let matches = true;
      for (let i = 0; i < Math.max(actual.length, expected.length); i++) {
        const a = actual[i] ?? "null",
          b = expected[i] ?? "null";
        steps.push(step(44, 46, "节点 " + i + "，输入 " + a + "，课程链表 " + b + "。", [a, b], [0, 1]));
        if (a !== b) {
          matches = false;
          break;
        }
      }
      steps.push(
        step(
          matches ? 50 : 47,
          matches ? 52 : 48,
          matches ? "内容与长度均相同，成功信息写入标准错误输出。" : "equals 返回 false，进入失败分支。",
        ),
      );
      return phaseOutput(matches ? "校验通过。" : "校验失败。", steps, actual);
    },
    phaseSource(17, [
      ...lab02Refs(16, 18, 27, 34),
      source("链表相等的递归判断", "lab02/src/common/IntList.java", 39, 52),
    ]),
  ),
  task(
    "phase0",
    "第一关 · 字符串相等",
    "ready",
    [bomb, 13, 42],
    "作者提交 39291226。课程先求 hello 的 Java 哈希，再以固定种子洗牌并逐字符比较。",
    [passwordField("39291226")],
    ({ answer }) => {
      const expected = shuffleHash("hello", 1337).join(""),
        matches = answer === expected;
      return phaseOutput(
        matches ? "校验通过。" : "校验失败。",
        [
          submitted(14, "作者在 BombMain 中填写字符串 39291226。", ["39291226"]),
          step(13, 16, "hello 的 hashCode 为 " + javaHash("hello") + "。"),
          step(17, 18, "种子 1337 洗牌后得到 " + expected + "。", expected.split("")),
          step(35, 37, "比较输入「" + answer + "」与课程结果。"),
          step(matches ? 41 : 38, matches ? 41 : 39, matches ? "进入成功分支。" : "进入失败分支。"),
        ],
        expected.split(""),
      );
    },
    phaseSource(14, lab02Refs(13, 15, 18, 25)),
  ),
  task(
    "phase2",
    "第三关 · 集合迭代位置",
    "ready",
    [bomb, 55, 75],
    "作者提交 −81201430。课程把固定种子生成的十万个不同整数放入 HashSet，比较遍历下标 1337 的值。此处复现该课程用例的比较，HashSet 的遍历顺序取决于 Java 实现。",
    [passwordField("-81201430")],
    ({ answer }) => {
      const steps = [
        submitted(20, "作者在 BombMain 中填写整数文本 −81201430。", ["-81201430"]),
        step(55, 60, "Random 的种子为 1337。循环直到集合含 100000 个不同整数。"),
        step(62, 65, "遍历编号从 0 开始，在课程用例的第 1338 项解析输入。", ["i = 1337", "−81201430"]),
      ];
      if (
        !/^[+-]?\d+$/.test(answer) ||
        !Number.isInteger(Number(answer)) ||
        Number(answer) < -2147483648 ||
        Number(answer) > 2147483647
      ) {
        steps.push(step(65, 65, "Integer.parseInt 无法解析该 32 位整数。"));
        return phaseOutput("NumberFormatException，输入必须是 Java int 的十进制写法。", steps);
      }
      const matches = Number(answer) === -81201430;
      steps.push(step(65, 68, "整数比较结果为 " + matches + "。", [Number(answer), -81201430]));
      steps.push(
        step(
          matches ? 74 : 70,
          matches ? 74 : 72,
          matches ? "写出调试输入，作为课程测试校验的输出。" : "进入失败分支。",
        ),
      );
      return phaseOutput(matches ? "校验通过。" : "校验失败。", steps);
    },
    phaseSource(20, lab02Refs(19, 21, 36, 44)),
  ),
];

const adventure = "lab03/src/adventure/";
const puzzle = "lab03/src/puzzle/Puzzle.java";

export const lab03 = [
  task(
    "palindrome",
    "回文房间号的第一个越界位置",
    "course",
    [adventure + "PalindromeStage.java", 35, 84],
    "课程调试材料先把数字串变成链表。以 606 为例，第一次 charAt 就访问下标 3。还可以独立检查反转循环漏掉的尾节点。",
    [
      field("digits", "十进制房间号", "606"),
      choice("mode", "检查位置", "从入口执行", ["从入口执行", "单独检查反转"]),
    ],
    (v) => {
      const digits = shortText(v.digits),
        chars = digits.split("");
      if (!/^[+-]?\d+$/.test(digits) || Number(digits) < -2147483648 || Number(digits) > 2147483647)
        return output("课程会要求重新输入整数。", [step(35, 40, "isInt 检查没有通过。")]);
      if (v.mode === "单独检查反转") {
        const reversed = [],
          steps = [step(65, 66, "独立向 reverseList 提供节点 " + chars.join(" → ") + "。", chars)];
        for (let i = 0; i + 1 < chars.length; i++) {
          reversed.unshift(chars[i]);
          steps.push(step(67, 69, "把 " + chars[i] + " 插到新链表头。", reversed, [0]));
        }
        steps.push(step(67, 71, "末节点 rest 为 null，循环直接结束。", reversed));
        return output(
          "反转结果 " + (reversed.join(" → ") || "null") + "，末节点被跳过。",
          steps,
          reversed,
        );
      }
      return output(
        "StringIndexOutOfBoundsException，首次访问的下标是 " + digits.length + "。",
        [
          step(36, 42, "数字能解析成 int，调用 digitsToIntList。", chars),
          step(78, 80, "字符数为 " + chars.length + "，循环令 i = " + chars.length + "。", chars),
          step(
            81,
            81,
            "charAt(" +
              chars.length +
              ") 超出有效下标 0 到 " +
              (chars.length - 1) +
              "，方法在建链前停止。",
            chars,
          ),
        ],
        chars,
      );
    },
    { initialSource: { lines: [78, 81] } },
  ),
  task(
    "bee-count",
    "数蜜蜂时的空引用与边界",
    "course",
    [adventure + "BeeCountingStage.java", 14, 90],
    "观察课程版本第一次登记合法输入时的空引用。切至 sumInput 可单独检查循环终点。",
    [
      field("counts", "依次输入的整数", "3, 7, 7"),
      choice("mode", "检查位置", "登记第一组", ["登记第一组", "单独检查 sumInput"]),
    ],
    (v) => {
      const values = integers(v.counts);
      if (v.mode === "登记第一组") {
        if (!values.length)
          return output("等待第一组整数输入。", [step(46, 50, "当前尚无可登记的答案。")]);
        return output("NullPointerException，input.add(" + values[0] + ") 的接收对象为 null。", [
          step(14, 18, "input 只声明为 List，构造器没有为它创建列表。"),
          step(46, 51, "第一项「" + values[0] + "」是合法整数。"),
          step(52, 52, "对空引用调用 add，后面的求和逻辑不会执行。"),
        ]);
      }
      let sum = 0;
      const steps = [step(84, 85, "独立提供一个已经初始化的列表。", values)];
      values.forEach((n, i) => {
        sum = (sum + n) | 0;
        steps.push(step(86, 87, "读第 " + i + " 项，部分和为 " + sum + "。", values, [i]));
      });
      steps.push(step(86, 87, "i 等于 size 时仍满足 <=，get(" + values.length + ") 越界。", values));
      return output("IndexOutOfBoundsException，下标 " + values.length + " 等于列表长度。", steps);
    },
  ),
  task(
    "species",
    "比较两份物种名单",
    "course",
    [adventure + "SpeciesListStage.java", 70, 103],
    "每命中一个物种就从参考副本中移除它。整数除法会舍去部分匹配的小数。空参考名单会触发除零。",
    [
      choice("ref", "参考名单", "leopards, bison", [
        "leopards, bison",
        "squirrels, hummingbirds",
        "空名单",
      ]),
      field("names", "回答，用逗号分隔", "leopards"),
    ],
    (v) => {
      const ref = v.ref === "空名单" ? [] : v.ref.split(", "),
        copy = [...ref];
      const a = shortText(v.names, 100);
      const names = a === "" ? [] : a.toLowerCase().split(/ *, */);
      while (names.length && names.at(-1) === "") names.pop();
      let count = 0;
      const steps = [
        step(74, 79, "回答被拆为 [" + names.join(", ") + "]。"),
        step(93, 95, "复制参考名单，计数从 0 开始。", copy),
      ];
      for (const name of names) {
        const i = copy.indexOf(name);
        if (i !== -1) {
          count++;
          copy.splice(i, 1);
        }
        steps.push(step(96, i === -1 ? 97 : 99, "读取 " + name + "，匹配数为 " + count + "。", copy));
      }
      if (!ref.length)
        return output("ArithmeticException，整数除以 0。", [
          ...steps,
          step(102, 102, "参考名单长度为 0。"),
        ]);
      const score = Math.trunc(count / ref.length);
      steps.push(step(102, 102, count + " / " + ref.length + " 采用整数除法，结果为 " + score + "。"));
      return output("实际相似度 " + score + "，已命中 " + count + " / " + ref.length + "。", steps);
    },
  ),
  task(
    "machine",
    "逐项最大值之和的调试",
    "course",
    [adventure + "MachineStage.java", 80, 144],
    "课程示例应该返回 26。逐对查看位运算选出的值，再检查累加器为何把原来的 sum 又加了一次。",
    [field("first", "数组 A", "1, -10, 3"), field("second", "数组 B", "0, 20, 5")],
    (v) => {
      const a = integers(v.first),
        b = integers(v.second);
      if (a.length !== b.length)
        return output(
          "arrayMax 返回 null，直接调用聚合方法将在 arraySum 读取 x.length 时触发 NullPointerException。",
          [
            step(108, 111, "检测到两个数组长度不一致。"),
            step(125, 128, "聚合方法随后把 null 作为 x 传入。"),
          ],
        );
      const picked = [],
        steps = [step(140, 142, "先调用 arrayMax，再把结果交给 arraySum。")];
      a.forEach((x, i) => {
        const y = b[i],
          difference = (y - x) | 0;
        const item = (y & (difference >> 31)) | (x & (~difference >> 31));
        picked.push(item);
        steps.push(
          step(80, 85, "位置 " + i + "，mysteryMax(" + x + ", " + y + ") 选出 " + item + "。", picked, [
            i,
          ]),
        );
      });
      let sum = 0;
      picked.forEach((n, i) => {
        const old = sum,
          intermediate = (sum + n) | 0;
        sum = (sum + intermediate) | 0;
        steps.push(
          step(
            125,
            130,
            "旧 sum = " + old + "，mysteryAdd 得 " + intermediate + "，再次相加得到 " + sum + "。",
            picked,
            [i],
          ),
        );
      });
      steps.push(step(140, 143, "返回当前程序的聚合结果 " + sum + "。"));
      return output(
        "当前结果 " +
          sum +
          "，按题意逐项取最大值求和应为 " +
          a.reduce((n, x, i) => (n + Math.max(x, b[i])) | 0, 0) +
          "。",
        steps,
        picked,
      );
    },
  ),
  task(
    "puzzle",
    "可选谜题 · 在异常处观察 guessThis",
    "todo",
    [puzzle, 20, 69],
    "仓库的 answer.txt 只有 TODO。原程序首先尝试从文件读整数。输入一个猜测可独立重放课程随机数序列，追踪触发异常时的变量。",
    [field("answer", "模拟答案文件的第一行", "TODO")],
    ({ answer }) => {
      const text = shortText(answer).trim().split(/\s+/)[0];
      if (!/^[+-]?\d+$/.test(text) || Number(text) < -2147483648 || Number(text) > 2147483647)
        return output("RuntimeException，答案文件中没有可读的整数。", [
          step(20, 21, "先从 answer.txt 读取答案。"),
          step(47, 53, "读到占位行，扫描结束后抛出异常。"),
        ]);
      const n = Number(text);
      const steps = [
        step(47, 49, "读出整数 " + n + "。"),
        step(56, 57, "该数字文本的 Java 哈希为 " + javaHash(String(n)) + "。"),
      ];
      if (javaHash(String(n)) === -32772622)
        return output("课程校验通过，返回 " + n + "。", [
          ...steps,
          step(23, 25, "字符串哈希满足课程断言。"),
        ]);
      const random = javaRandom(1678971254);
      let guess = 0;
      for (let i = 0; i < 1323; i++) {
        if (random() !== -2034104197) continue;
        steps.push(step(29, 32, "外层 i = " + i + "，随机值触发 erroringMethod。"));
        while (random(100) !== 10) {
          guess = (guess + random()) | 0;
          const index = random(33);
          steps.push(
            step(66, 68, "guessThis = " + guess + "，将读取字符串数组下标 " + index + "。", [
              "guessThis = " + guess,
              "i = " + index,
            ]),
          );
          if (index === 32)
            return output("ArrayIndexOutOfBoundsException，下标 32，guessThis = " + guess + "。", steps);
        }
      }
      return output("外层循环结束，返回 0。", [...steps, step(35, 35, "返回默认值。")]);
    },
    { related: [source("未填写的个人答案文件", "lab03/src/puzzle/answer.txt", 1, 1)] },
  ),
];

const wordFile = "lab04/magic_word.txt";
const gitHref = "https://sp24.datastructur.es/labs/lab04/";
const gitParts = [
  [
    "form-local",
    "本地提交与历史 · 第一份问卷",
    "课程第一份问卷在 Beacon 提交，覆盖本地提交和历史。两份问卷的完成词共用第一行。",
    "#git-exercise-part-11",
  ],
  [
    "form-remotes",
    "分支与远端 · 第二份问卷",
    "课程第二份问卷在 Beacon 提交。两份问卷全部完成后，把得到的词写入第一行。",
    "#git-exercise-part-12",
  ],
  [
    "history",
    "从旧提交查找记录",
    "课程第二部分要求查看旧版本的 password.txt，把找到的词写入第二行。",
    "#part-21",
  ],
  [
    "branch",
    "切换分支查看提交",
    "课程要求切换到 erik 分支，核对提交信息，并把找到的词写入第三行。",
    "#part-22",
  ],
  [
    "remote",
    "合并远端练习仓库",
    "课程要求添加另一个练习仓库、合并历史并处理冲突，把得到的词写入第四行。",
    "#part-23",
  ],
];
export const lab04 = [
  task(
    "record",
    "查看 Git 练习的提交物",
    "todo",
    [wordFile, 1, 1],
    "这一版本的 magic_word.txt 为 0 字节。可核对的结论是「本仓库未见记录」。线下练习与问卷状态须以对应平台为准。",
    [],
    () =>
      output("0 字节。本仓库未见记录。", [
        step(1, 1, "打开固定版本的 magic_word.txt，文件内容为空。", ["0 字节"]),
      ]),
    { action: "查看提交物", related: [site("课程练习说明", gitHref)] },
  ),
  ...gitParts.map(([id, title, detail, fragment]) =>
    task(id, title, "course", [wordFile, 1, 1], detail + "本仓库未见该行记录。", [], undefined, {
      related: [site("课程练习说明", gitHref + fragment)],
    }),
  ),
];
