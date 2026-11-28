import { bracket, exercise, integer, number, output, select, step } from "./common.js";

const linked = { assignment: "proj1c", exercise: "linked-add-first", label: "后续链表实现" };
const ring = { assignment: "proj1c", exercise: "array-add-first", label: "后续环形数组实现" };
const aTest = "proj1a/tests/LinkedListDeque61BTest.java";

function example({ id, title, summary, start, end, calls }) {
  return exercise({
    id,
    title,
    summary,
    status: "course",
    path: aTest,
    start,
    end,
    related: linked,
    fields: [number("count", "依次展示的调用数", calls.length, 1, calls.length)],
    action: "展开课程用例",
    run(v) {
      const cells = [],
        steps = [];
      for (const [op, value, line, assertion] of calls.slice(0, integer(v.count))) {
        if (op === "addFirst") cells.unshift(value);
        else cells.push(value);
        steps.push(
          step(`${op}(${value})，课程注释给出的顺序为 ${bracket(cells)}。`, line, assertion, cells, [
            op === "addFirst" ? 0 : cells.length - 1,
          ]),
        );
      }
      return output("课程预期 " + bracket(cells), steps, cells);
    },
  });
}

const contracts = {
  addFirst: [9, 14, "将元素插入队首"],
  addLast: [16, 21, "将元素插入队尾"],
  toList: [23, 28, "返回队列元素的列表副本"],
  isEmpty: [30, 35, "判断队列是否为空"],
  size: [37, 42, "返回元素个数"],
  removeFirst: [44, 49, "移出队首，空队列返回 null"],
  removeLast: [51, 56, "移出队尾，空队列返回 null"],
  get: [58, 67, "迭代取第 index 项，越界返回 null"],
  getRecursive: [69, 77, "递归取第 index 项，越界返回 null"],
};
function contract(project, related) {
  return exercise({
    id: "deque-interface",
    title: "Deque61B 的九个接口方法",
    summary: "选择方法，查看该阶段课程接口声明的参数和返回约定。具体方法体可在 Project 1C 对照。",
    status: "course",
    path: project + "/src/Deque61B.java",
    start: 9,
    end: 77,
    related,
    fields: [select("method", "接口方法", Object.keys(contracts))],
    action: "查看约定",
    run({ method }) {
      const [a, b, description] = contracts[method];
      return output(
        description,
        [step(method + " 的接口约定为" + description + "。", a, b, [method])],
        [method],
      );
    },
  });
}
export const proj1a = [
  example({
    id: "example-add-first",
    title: "连续三次 addFirst",
    summary: "逐步揭开课程测试注释里的三次头插与断言。本阶段仓库保留了示例，链表方法体见 Project 1C。",
    start: 11,
    end: 29,
    calls: [
      ["addFirst", "back", 16, 17],
      ["addFirst", "middle", 19, 20],
      ["addFirst", "front", 22, 23],
    ],
  }),
  example({
    id: "example-add-last",
    title: "连续三次 addLast",
    summary: "按课程注释依次把 front、middle、back 放到尾端，最后核对顺序。",
    start: 31,
    end: 41,
    calls: [
      ["addLast", "front", 37, 37],
      ["addLast", "middle", 38, 38],
      ["addLast", "back", 39, 40],
    ],
  }),
  example({
    id: "example-mixed",
    title: "交替操作队伍两端",
    summary: "课程示例先后五次插入整数，最后的断言同时检查值和顺序。",
    start: 43,
    end: 57,
    calls: [
      ["addLast", "0", 50, 50],
      ["addLast", "1", 51, 51],
      ["addFirst", "-1", 52, 52],
      ["addLast", "2", 53, 53],
      ["addFirst", "-2", 54, 56],
    ],
  }),
  contract("proj1a", linked),
  exercise({
    id: "node-structure",
    title: "双链节点的结构断言",
    status: "course",
    summary:
      "课程的反射检查要求恰好两个 Node 引用及一个元素字段。修改假设的字段数，可以逐个检查这两条断言。此阶段的链表源码尚缺。",
    path: "proj1a/tests/PreconditionTest.java",
    start: 77,
    end: 90,
    related: linked,
    fields: [number("links", "Node 引用数", 2, 0, 6), number("values", "元素字段数", 1, 0, 6)],
    action: "检查节点结构",
    run(v) {
      const links = integer(v.links),
        values = integer(v.values),
        rows = [step("按类型统计非合成字段。", 80, 84, [links, values])];
      rows.push(
        step(
          links === 2 ? "节点引用恰好两个。" : "节点引用数与课程断言不符。",
          86,
          87,
          [links, values],
          [0],
        ),
      );
      if (links !== 2) return output("第一条断言失败", rows);
      rows.push(
        step(
          values === 1 ? "元素字段恰好一个。" : "元素字段数与课程断言不符。",
          88,
          89,
          [links, values],
          [1],
        ),
      );
      return output(values === 1 ? "两条结构断言均满足" : "第二条断言失败", rows);
    },
  }),
  exercise({
    id: "linked-stage",
    title: "本阶段的链表实现",
    summary:
      "Project 1A 的 src 中只提交了 Deque61B 接口。后续的哨兵节点和首尾指针可以到 Project 1C 操作。",
    status: "todo",
    path: "proj1a/src/Deque61B.java",
    start: 7,
    end: 21,
    related: linked,
  }),
];
export const proj1b = [
  exercise({
    id: "array-shell",
    title: "ArrayDeque61B 阶段空类",
    summary:
      "该阶段的文件只含包名、类名和空类体。进入 Project 1C 可观察首次 addFirst(A) 写入 0 号槽，nextFirst 绕到 7。",
    status: "todo",
    path: "proj1b/src/ArrayDeque61B.java",
    start: 1,
    end: 4,
    related: ring,
  }),
  contract("proj1b", ring),
  exercise({
    id: "backing-fields",
    title: "数组和基本类型的字段约束",
    summary: "课程预检通过反射筛选字段，允许基本类型、Object[] 和编译器生成的合成字段。",
    status: "course",
    path: "proj1b/tests/ArrayDeque61BPreconditionTest.java",
    start: 12,
    end: 20,
    related: ring,
    fields: [select("type", "待检查的字段类型", ["Object[]", "int", "List", "编译器合成字段"])],
    action: "查看测试条件",
    run({ type }) {
      const flagged = type === "List";
      return output(flagged ? "会进入 badFields" : "通过该项过滤", [
        step("检查字段的类型和 synthetic 标志。", 15, 17, [type], [0]),
        step(
          flagged ? "出现了被筛出的字段，空列表断言会失败。" : "badFields 为空，满足示例中的断言。",
          19,
          19,
          flagged ? [type] : [],
        ),
      ]);
    },
  }),
];
