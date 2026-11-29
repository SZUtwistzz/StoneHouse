import raw from "./prediction-data.js";
import { exercise, select, text, step, output } from "./shared.js";

const topics = {
  "python-basics": ["变量与表达式", "逐句推测交互式 Python 的输出，区分给变量赋值和读取变量。"],
  control: ["条件与循环", "跟随 xk、how_big 和两个 while 例子，分清返回值与打印顺序。"],
  "debugging-quiz": [
    "调试与测试判断",
    "从回溯、doctest 和 ok 命令的课程选择题中挑一题，检查自己的判断。",
  ],
  "if-statements": [
    "if 与 elif 的输出",
    "在 ab 和 bake 的分支中推测打印顺序。课程文件保存锁定的校验值，这里显示相应表达式在 Python 中的结果。",
  ],
  "hof-wwpd": [
    "函数也可以作为返回值",
    "追踪 cake、chocolate 和 snake 依次绑定到哪个对象。锁定用例按题中的表达式求值。",
  ],
  lambda: ["Lambda 与高阶函数", "从参数、求值时机和嵌套调用中选择一道课程题，先预测再核对。"],
  "short-circuit": [
    "布尔表达式的短路求值",
    "观察 and、or 和 not 在何处停止，以及其中的 print 是否发生。",
  ],
  "lists-wwpd": [
    "列表索引与成员判断",
    "选一道索引、成员判断或 range 表达式，与仓库记录的课程期望核对。",
  ],
  "list-comprehensions-wwpd": ["列表推导式", "改变要查看的推导式，预测映射和筛选后会出现哪些元素。"],
  pokemon: ["字典的键与更新", "跟随课程里的 pokemon 字典，区分访问键、修改值以及成员查询。"],
  "iterators-wwpd": ["迭代器与耗尽", "观察 next、iter、map 和 zip 各自读取了哪些元素。"],
  "list-mutation": ["列表变更与别名", "对照 append、切片和 is，推测哪一个名称看得到就地修改。"],
  "inheritance-abc": ["类属性与实例属性", "A、B、C 共享部分属性。选择语句，查看赋值后的属性查找结果。"],
  link: [
    "Link 的引用与显示",
    "课程用例记录了 first、rest、自引用和字符串表示的期望。这份用例的导入行写着 lab08。",
  ],
};

// The Chinese question names also make the long English source prompts usable
// in a narrow selector. The course's exact choices accompany each prompt.
const conceptNames = {
  "lab01/debugging-quiz": [
    "回溯中最后一次函数调用",
    "回溯中的错误成因",
    "如何写出平方函数的 doctest",
    "何时使用临时打印",
    "如何标记调试输出",
    "进入失败测试的交互环境",
    "选出错误的调试观念",
  ],
  "lab02/lambda": ["lambda 与 def 的差异", "这个 lambda 有几个形参", "lambda 函数体何时求值"],
  "hog/00": ["怎样掷一次公平六面骰"],
  "hog/05": ["什么时候继续游戏", "策略函数的返回值", "玩家 1 的实参顺序", "给定比分时策略选几颗"],
  "hog/08": ["为何属于高阶函数", "被平均函数的参数数量"],
  "hog/09": ["并列最高时如何选骰数"],
  "cats/EC": ["装饰器是什么", "为什么使用装饰器", "将装饰器应用到函数"],
  "ants/00": [
    "生命归零意味着什么",
    "Insect 的类属性",
    "health 存在哪里",
    "子类的 damage 存在哪里",
    "Ant 和 Bee 的共同父类",
    "蚂蚁和蜜蜂共有的行为",
    "基础地点能容纳哪些昆虫",
    "蜜蜂回合如何行动",
    "游戏何时判负",
  ],
  "ants/01": ["部署成本怎样扣除", "food_cost 的属性种类"],
  "ants/02": ["Place 在通道中代表什么", "何时设置反向入口", "何时设置出口"],
  "ants/03": [
    "投手如何选蜜蜂",
    "如何找到前方一格",
    "蜜蜂从哪里进入通道",
    "如何辨认蜂巢",
    "前方没有蜜蜂时的返回值",
  ],
  "ants/04": [
    "两种投手的父类",
    "普通投手的射程",
    "长程投手的最短射程",
    "短程投手的最远射程",
    "加入射程后如何选目标",
  ],
  "ants/05": ["找到火蚁所处地点", "读取同格所有蜜蜂", "修改列表时应遍历什么"],
  "ants/06": ["墙蚁的父类", "墙蚁每回合做什么", "默认 action 来自哪一类", "不重写 action 时发生什么"],
  "ants/07": ["咀嚼计时存在哪里", "什么时候能再次吞食", "吞下哪一只蜜蜂"],
  "ants/08": ["课程的分题自查"],
  "ants/08a": ["容器将内部蚂蚁存在哪里", "容器怎样保护内部蚂蚁"],
  "ants/08b": ["什么时候允许两只蚁同格", "地点应直接指向哪只蚁", "容器保护哪只蚁"],
  "ants/08c": ["保镖的直接父类"],
  "ants/09": ["坦克与保镖的行动差别"],
  "ants/10": ["昆虫进入水域会怎样", "防水属性存在哪里", "哪个方法在生命归零时移除昆虫"],
  "ants/11": ["潜水投手与普通投手的差别", "潜水投手需重写哪些属性"],
  "ants/12": ["蚁后每回合的行动", "蚂蚁的败局条件"],
  "ants/optional1": [
    "哪些蚁有 blocks_path",
    "哪种蚂蚁不挡路",
    "蜜蜂什么时候被阻挡",
    "忍者如何伤害同格的蜂",
  ],
};
const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const tail = (path) => path.split("/").at(-1).replace(/\.py$/u, "");
function normalize(value) {
  return value.trim().replace(/\r\n?/gu, "\n");
}
function shortSource(value) {
  return value
    .split("\n")[0]
    .replace(/\s+#.*$/u, "")
    .trim();
}

function unpack(file, key) {
  const cases = [],
    stem = tail(file.file);
  let concept = 0;
  for (const group of file.groups) {
    if (group.kind === "concept" || group.kind === "question") {
      const [first, last, prompt, options, index, reference] = group.rows;
      const label = conceptNames[`${key}/${stem}`]?.[concept++] || prompt;
      const answer = index === null ? "此项由学习者自行确认。" : options[index];
      cases.push({
        name: label,
        path: file.file,
        first,
        last,
        answer,
        answerLines: reference,
        context: prompt,
        options,
        index,
        origin:
          index === null
            ? "课程自查"
            : group.kind === "question"
              ? "课程记录的选项"
              : "按题意核对的选项",
      });
      continue;
    }
    const prefix = [];
    for (const [first, last, command, response] of group.rows) {
      if (response !== undefined) {
        const fromRun = group.kind === "executed";
        cases.push({
          name: shortSource(command),
          path: file.file,
          first,
          last,
          answer: response,
          context: prefix.join("\n"),
          expression: command,
          answerLines: fromRun ? [first, last] : [last + 1, last + response.split("\n").length],
          origin: fromRun ? "Python 求值" : "课程记录的期望",
        });
      }
      prefix.push(command);
    }
  }
  return cases;
}

function makeQuiz(key, id, title, summary, files) {
  const list = files.flatMap((file) => unpack(file, key));
  const options = list.map((c, i) => `${i + 1} · ${c.name}`);
  const first = list[0];
  const item = exercise(
    key,
    id,
    title,
    summary,
    first.first,
    first.last,
    [select("case", "课程题目", options), text("guess", "你的预测（选择题填字母）", "", 540, true)],
    (values) => {
      const c = list[options.indexOf(values.case)];
      const guess = normalize(values.guess);
      const choice = c.options ? c.options.map((s, i) => `${letters[i]}. ${s}`).join("\n") : "";
      const prompt = c.options
        ? `${c.context}\n${choice}`
        : `${c.context ? c.context + "\n" : ""}>>> ${c.expression}`;
      const reference = c.options && c.index !== null ? `${letters[c.index]} · ${c.answer}` : c.answer;
      const same =
        c.index === null
          ? null
          : guess === normalize(c.answer) ||
            (c.options && guess.toUpperCase() === letters[c.index]) ||
            (/^[A-Z]\w*Error$/u.test(c.answer) && guess.toLowerCase() === "error");
      const result = `${guess && same !== null ? (same ? "预测正确。" : "与预测不同。") : ""}${c.origin} · ${reference}`;
      const a = {
        ...step(
          c.options ? c.context : `按用例前面的定义，推测 ${shortSource(c.expression)} 的输出。`,
          c.first,
          c.last,
        ),
        path: c.path,
        result: prompt,
      };
      const b = { ...step(`${c.origin} · ${reference}`, ...c.answerLines), path: c.path, result };
      return output(result, [a, b], [], [], { initial: { result: prompt, cells: [] } });
    },
    { status: "course", path: first.path, action: "查看题目与答案" },
  );
  item.advanceAction = true;
  return item;
}

const byAssignment = {};
const projectFiles = { hog: [], cats: [], ants: [] };
for (const file of raw) {
  if (file.file.startsWith("lab/")) {
    const key = file.file.split("/")[1],
      stem = tail(file.file);
    const [name, summary] = topics[stem];
    const quiz = makeQuiz(key, `quiz-${stem}`, `课程预测 · ${name}`, summary, [file]);
    (byAssignment[key] ||= []).push(quiz);
  } else {
    const name = file.file.includes("/ants/") ? "ants" : file.file.includes("/cats/") ? "cats" : "hog";
    projectFiles[name].push(file);
  }
}

byAssignment.hog = [
  makeQuiz(
    "hog",
    "strategy-concepts",
    "课程自测 · 骰子与策略",
    "选择课程给出的骰序、回合条件或策略问题，与原测试中的期望核对。",
    projectFiles.hog,
  ),
];
byAssignment.cats = [
  makeQuiz(
    "cats",
    "decorator-quiz",
    "加分 · 装饰器预测",
    "从课程测试的概念题和两段装饰器示例中选择，预测包装后的函数输出。",
    projectFiles.cats,
  ),
];
byAssignment.ants = [
  makeQuiz(
    "ants",
    "insect-basics",
    "00 · 昆虫与通道",
    "基础题涵盖生命值、地点和胜负条件。答案按开场阶段的规则核对。",
    projectFiles.ants.filter((file) => tail(file.file) === "00"),
  ),
  makeQuiz(
    "ants",
    "rules-quiz",
    "课程自测 · 各类蚂蚁的规则",
    "选择一条规则，查看课程对于射程、容器、障碍和行动顺序的描述。",
    projectFiles.ants.filter((file) => tail(file.file) !== "00"),
  ),
];
export { byAssignment, projectFiles };
