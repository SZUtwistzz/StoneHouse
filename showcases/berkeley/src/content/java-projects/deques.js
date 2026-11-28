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

const base = "proj1c/src/deque/";
const arrayPath = base + "ArrayDeque61B.java";
const linkedPath = base + "LinkedListDeque61B.java";
const maxPath = base + "MaxArrayDeque61B.java";
const items = (initial = "front,middle,back") => field("items", "初始元素，从队首到队尾", initial);
const indexField = number("index", "读取下标", 1, -100, 100);
const valueField = field("value", "插入的元素", "A");
const shownValue = (v) => (v === null ? "null" : String(v));
const readItems = (v) => list(v.items, 24);
const getValue = (v) => {
  const t = String(v.value).trim();
  check(t.length > 0 && t.length <= 80, "请填入 1 至 80 个字符作为元素。");
  return t;
};
const wrap = (index, n) => ((index % n) + n) % n;

class Ring {
  constructor(values = []) {
    this.slots = Array(8).fill(null);
    this.first = 0;
    this.last = 1;
    this.size = 0;
    values.forEach((v) => this.put("last", v));
  }
  index(i) {
    return wrap(this.first + 1 + i, this.slots.length);
  }
  logical() {
    return Array.from({ length: Math.max(0, this.size) }, (_, i) => this.slots[this.index(i)]);
  }
  view() {
    return this.slots.map((v, i) => `${i} · ${v ?? "空"}`);
  }
  resize(length) {
    const values = this.logical();
    this.slots = Array(length).fill(null);
    values.forEach((v, i) => {
      this.slots[i] = v;
    });
    this.first = length - 1;
    this.last = this.size;
  }
  put(side, v) {
    if (this.size === this.slots.length) this.resize(this.size * 2);
    const i = side === "first" ? this.first : this.last;
    this.slots[i] = v;
    if (side === "first") this.first = wrap(i - 1, this.slots.length);
    else this.last = wrap(i + 1, this.slots.length);
    this.size++;
    return i;
  }
  shouldShrink() {
    return this.slots.length >= 16 && this.size / this.slots.length < 0.25;
  }
  take(side) {
    if (this.shouldShrink()) this.resize(this.slots.length / 2);
    const i = side === "first" ? this.index(0) : wrap(this.last - 1, this.slots.length);
    if (side === "first") this.first = i;
    else this.last = i;
    this.size--;
    return { value: this.slots[i], i };
  }
}

function addArray(side) {
  const front = side === "first";
  return exercise({
    id: "array-add-" + side,
    title: front ? "环形数组 · addFirst" : "环形数组 · addLast",
    path: arrayPath,
    start: front ? 14 : 32,
    end: front ? 29 : 40,
    summary: front
      ? "初始 nextFirst 为 0。在空数组插入 A，观察首端空位越过边界，绕回 7 号槽。"
      : "写入 nextLast 指向的空槽，用 floorMod 移动下一个尾端空位。预置元素通过 addLast 依次放入。",
    fields: [items(front ? "" : "A,B"), { ...valueField, value: front ? "A" : "C" }],
    action: front ? "插入队首" : "插入队尾",
    run(v) {
      const ring = new Ring(readItems(v)),
        value = getValue(v),
        steps = [];
      const full = ring.size === ring.slots.length;
      if (full) ring.resize(ring.slots.length * 2);
      steps.push(
        step(
          full ? "已满，先按队列顺序复制到双倍容量的数组。" : "检查容量，当前槽位足够。",
          front ? 22 : 33,
          front ? 24 : 35,
          ring.view(),
        ),
      );
      const index = front ? ring.first : ring.last;
      ring.slots[index] = value;
      steps.push(
        step(`将 ${value} 写入 ${index} 号槽。`, front ? 25 : 36, front ? 25 : 36, ring.view(), [index]),
      );
      const cursor = front ? "nextFirst" : "nextLast";
      ring[side] = wrap(index + (front ? -1 : 1), ring.slots.length);
      ring.size++;
      steps.push(
        step(
          `${cursor} 移到 ${ring[side]}，元素数变为 ${ring.size}。`,
          front ? 26 : 37,
          front ? 28 : 39,
          ring.view(),
          [ring[side]],
        ),
      );
      return output(
        `${bracket(ring.logical())} · ${cursor} = ${ring[side]} · size = ${ring.size}`,
        steps,
        ring.view(),
      );
    },
  });
}

function removeArray(side) {
  const front = side === "first";
  return exercise({
    id: "array-remove-" + side,
    title: front ? "环形数组 · removeFirst" : "环形数组 · removeLast",
    status: "partial",
    path: arrayPath,
    start: front ? 68 : 79,
    end: front ? 76 : 87,
    summary:
      "在移出前检查利用率，随后移动空位指针。提交没有空队列保护，旧值也会留在物理槽内。可以清空输入观察 size。",
    fields: [items()],
    action: front ? "移出队首" : "移出队尾",
    run(v) {
      const ring = new Ring(readItems(v)),
        rows = [];
      rows.push(
        step(
          ring.shouldShrink() ? "利用率低于 1/4，先缩容。" : "检查利用率，维持当前容量。",
          front ? 69 : 80,
          front ? 71 : 82,
          ring.view(),
        ),
      );
      const { i, value } = ring.take(side);
      rows.push(
        step(
          `空位指针移到 ${i} 号槽，size 变成 ${ring.size}。`,
          front ? 72 : 83,
          front ? 74 : 85,
          ring.view(),
          [i],
        ),
      );
      rows.push(
        step(`返回槽中的 ${shownValue(value)}。`, front ? 75 : 86, front ? 75 : 86, ring.view(), [i]),
      );
      return output(
        `返回 ${shownValue(value)} · size = ${ring.size} · ${bracket(ring.logical())}`,
        rows,
        ring.view(),
      );
    },
  });
}

function linkedMutation(side, remove) {
  const front = side === "first",
    op = (remove ? "remove" : "add") + (front ? "First" : "Last");
  const start = remove ? (front ? 60 : 70) : front ? 9 : 24,
    end = remove ? start + 7 : front ? 21 : 36;
  return exercise({
    id: "linked-" + (remove ? "remove" : "add") + "-" + side,
    title: "哨兵链表 · " + op,
    path: linkedPath,
    start,
    end,
    summary: remove
      ? "先检查是否为空，再把相邻节点重新连接到哨兵，最后返回被移出节点的值。"
      : "新节点的一端接到哨兵，另一端接到原来的邻居。空链表的首尾指针都指向哨兵本身。",
    fields: remove ? [items()] : [items(front ? "" : "A,B"), valueField],
    action: (remove ? "移出" : "插入") + (front ? "队首" : "队尾"),
    run(v) {
      const queue = readItems(v),
        rows = [],
        display = () => ["哨兵", ...queue, "哨兵"];
      if (remove && queue.length === 0)
        return output(
          "返回 null · size = 0",
          [step("队列为空，直接返回 null。", start + 1, start + 1, display())],
          display(),
        );
      const neighbor = queue.length ? queue[front ? 0 : queue.length - 1] : "哨兵";
      if (remove) {
        rows.push(
          step(`找到去掉的节点 ${neighbor}。`, start + 1, start + 2, display(), [
            front ? 1 : queue.length,
          ]),
        );
        if (front) queue.shift();
        else queue.pop();
        rows.push(
          step("哨兵和新的相邻节点互相指回。", start + 3, start + 4, display(), [
            front ? 0 : queue.length + 1,
          ]),
        );
        rows.push(step(`元素数减一，返回 ${neighbor}。`, start + 5, start + 6, display()));
      } else {
        const value = getValue(v);
        rows.push(
          step(`创建节点 ${value}，原先相邻的是 ${neighbor}。`, start + 1, start + 2, display(), [
            front ? 1 : queue.length,
          ]),
        );
        rows.push(
          step("更新原邻居指向新节点的引用。", start + 4, start + 5, display(), [
            front ? 1 : queue.length,
          ]),
        );
        if (front) queue.unshift(value);
        else queue.push(value);
        rows.push(
          step(
            `把 ${value} 连入链表，size 增至 ${queue.length}。`,
            front ? 17 : 32,
            front ? 20 : 35,
            display(),
            [front ? 1 : queue.length],
          ),
        );
      }
      return output(
        (remove ? "返回 " + neighbor + " · " : "") + bracket(queue) + " · size = " + queue.length,
        rows,
        display(),
      );
    },
  });
}

const readRanges = {
  array: {
    get: [90, 96],
    "get-recursive": [99, 109],
    "to-list": [43, 55],
    "is-empty": [58, 60],
    size: [63, 65],
    iterate: [151, 172],
    equals: [175, 193],
    string: [196, 207],
  },
  linked: {
    get: [80, 89],
    "get-recursive": [92, 101],
    "to-list": [39, 46],
    "is-empty": [49, 52],
    size: [55, 57],
    iterate: [103, 123],
    equals: [126, 142],
    string: [145, 156],
  },
};
const readTopics = {
  get: ["get", "按下标访问元素。环形数组换算物理下标，链表逐个节点前进。"],
  "get-recursive": ["getRecursive", "每次递归向前移动一个位置，并将剩余距离减一。"],
  "to-list": ["toList", "从队首开始复制各项，观察对空队列的处理。"],
  "is-empty": ["isEmpty", "检查当前元素数是否等于零。"],
  size: ["size", "读取记录在队列对象里的元素个数。"],
  iterate: ["iterator", "迭代器用 pos 记录进度，hasNext 检查上界，next 通过 get(pos) 取值。"],
  equals: ["equals", "先检查具体队列类与长度，再逐项比较。可用相同元素对照两种实现的类型检查。"],
  string: ["toString", "按下标连接元素，最后一项后面省去逗号，再补上右方括号。"],
};
function readExercise(kind, op) {
  const array = kind === "array",
    [start, end] = readRanges[kind][op],
    [name, summary] = readTopics[op];
  const fields = [items()];
  if (op.startsWith("get")) fields.push(indexField);
  if (op === "equals")
    fields.push(
      field("other", "另一个队列，从首到尾", "front,middle,back"),
      select("kind", "另一个队列的类型", ["同类型", "另一种队列"]),
    );
  return exercise({
    id: kind + "-" + op,
    title: (array ? "环形数组" : "哨兵链表") + " · " + name,
    status: array && op === "to-list" ? "partial" : "ready",
    summary,
    path: array ? arrayPath : linkedPath,
    start,
    end,
    fields,
    action: "执行 " + name,
    run(v) {
      const q = readItems(v),
        rows = [],
        n = q.length;
      const add = (text, a, b, cells = q, active = []) => rows.push(step(text, a, b, cells, active));
      if (op === "size" || op === "is-empty") {
        const value = op === "size" ? n : n === 0;
        add(
          `size 为 ${n}，返回 ${value}。`,
          start + 1,
          array || op === "size" || n === 0 ? start + 1 : start + 2,
        );
        return output(value, rows, q);
      }
      if (op.startsWith("get")) {
        const i = integer(v.index, "下标"),
          rec = op === "get-recursive";
        if (i < 0 || i >= n) {
          add(`下标 ${i} 在队列范围外，返回 null。`, start + 1, start + 1);
          return output("null", rows, q);
        }
        const ring = array ? new Ring(q) : null;
        const cells = array ? ring.view() : q,
          pos = (j) => (array ? ring.index(j) : j);
        add(
          array ? `队首位于物理槽 ${pos(0)}。` : "从哨兵的 next 读到第一个节点。",
          array ? (rec ? 102 : 92) : rec ? 95 : 83,
          array ? (rec ? 103 : 92) : rec ? 95 : 83,
          cells,
          [pos(0)],
        );
        if (rec || !array) {
          for (let j = 1; j <= i; j++) {
            const line = rec ? (array ? 108 : 100) : 85;
            add(`向前一步，剩余距离为 ${i - j}。`, line, line, cells, [pos(j)]);
          }
        }
        const line = rec ? (array ? 107 : 99) : array ? 94 : 88;
        add(`读取 ${q[i]}。`, line, !rec && array ? 95 : line, cells, [pos(i)]);
        return output(q[i], rows, cells);
      }
      if (op === "equals") {
        const other = list(v.other);
        if (v.kind === "另一种队列") {
          add("具体类不同，走到方法末尾并返回 false。", array ? 192 : 141, array ? 192 : 141);
          return output(false, rows, q);
        }
        if (other.length !== n) {
          add(
            `元素数分别为 ${n} 和 ${other.length}，返回 false。`,
            array ? 177 : 128,
            array ? 178 : 129,
          );
          return output(false, rows, q);
        }
        for (let i = 0; i < n; i++) {
          add(
            `比较第 ${i + 1} 项「${q[i]}」和「${other[i]}」。`,
            array ? 182 : 133,
            array ? 184 : 135,
            q,
            [i],
          );
          if (other[i] !== q[i]) return output(false, rows, q);
        }
        add("所有元素按顺序相等，返回 true。", array ? 189 : 139, array ? 189 : 139);
        return output(true, rows, q);
      }
      if (op === "to-list" && array && n === 0)
        return output("null", [step("数组版对空队列直接返回 null。", 43, 44)], []);
      const collected = [];
      const slice =
        op === "iterate"
          ? array
            ? [163, 166]
            : [114, 117]
          : op === "string"
            ? array
              ? [199, 202]
              : [148, 151]
            : array
              ? [49, 51]
              : [41, 42];
      for (let i = 0; i < n; i++) {
        collected.push(q[i]);
        add(
          `${op === "iterate" ? "next 返回" : op === "string" ? "拼入" : "复制"} ${q[i]}，已读 ${i + 1} 项。`,
          ...slice,
          collected,
          [i],
        );
      }
      const line =
        op === "iterate" ? (array ? 159 : 111) : op === "string" ? (array ? 205 : 154) : array ? 54 : 45;
      add(
        op === "iterate"
          ? "pos 等于 size，hasNext 返回 false。"
          : op === "string"
            ? "补上右方括号并返回字符串。"
            : "返回复制出的列表。",
        line,
        op === "string" ? line + 1 : line,
        collected,
      );
      return output(bracket(collected), rows, collected);
    },
  });
}

const resizing = [
  exercise({
    id: "array-grow",
    title: "数组扩容并重新排列",
    summary: "队列已满时复制到双倍容量，把逻辑首项放到 0 号槽。调整原队列长度可检查触发条件。",
    path: arrayPath,
    start: 111,
    end: 137,
    fields: [items("A,B,C,D,E,F,G,H")],
    action: "检查是否扩容",
    run(v) {
      const ring = new Ring(readItems(v)),
        rows = [];
      rows.push(step(`size 为 ${ring.size}，容量为 ${ring.slots.length}。`, 111, 113, ring.view()));
      if (ring.size === ring.slots.length) {
        const newSize = ring.slots.length * 2;
        const ordered = ring.logical();
        rows.push(step(`按队首顺序复制 ${bracket(ordered)}。`, 128, 132, ordered));
        ring.resize(newSize);
        rows.push(
          step(`nextFirst = ${ring.first}，nextLast = ${ring.last}。`, 134, 136, ring.view(), [
            ring.first,
            ring.last,
          ]),
        );
      }
      return output("容量 " + ring.slots.length + " · " + bracket(ring.logical()), rows, ring.view());
    },
  }),
  exercise({
    id: "array-shrink",
    title: "低利用率缩容",
    summary:
      "先插入九项以获得 16 槽，再从前端移出到指定余量。下一次出队之前，只有利用率严格小于 1/4 才会缩容。",
    path: arrayPath,
    start: 68,
    end: 149,
    fields: [number("before", "下一次出队前的元素数", 3, 3, 9)],
    action: "再移出一项",
    run(v) {
      const ring = new Ring("ABCDEFGHI".split("")),
        before = integer(v.before),
        rows = [];
      while (ring.size > before) ring.take("first");
      const shrink = ring.shouldShrink();
      rows.push(
        step(`利用率 ${ring.size}/16，${shrink ? "低于" : "达到或高于"} 1/4。`, 116, 122, ring.view()),
      );
      if (shrink) {
        ring.resize(ring.slots.length / 2);
        rows.push(step("按队首顺序复制到一半大小的新数组。", 139, 148, ring.view()));
      }
      const { value, i } = ring.take("first");
      rows.push(step(`从新队首移出 ${value}。`, 72, 75, ring.view(), [i]));
      return output(
        `容量 ${ring.slots.length} · 移出 ${value} · ${bracket(ring.logical())}`,
        rows,
        ring.view(),
      );
    },
  }),
];
function maxExercise(override) {
  const start = override ? 42 : 29,
    end = override ? 53 : 40;
  return exercise({
    id: override ? "max-override" : "max-default",
    title: override ? "用指定比较器求最大值" : "用默认比较器求最大值",
    summary: override
      ? "传给 max(c) 的比较器决定次序。相等时保留最先遇到的元素。"
      : "课程测试以字符串长度作为构造时的比较器。遍历队列，只在当前项严格更大时更新下标。",
    path: maxPath,
    start,
    end,
    fields: [
      items("fury road,2,red"),
      ...(override ? [select("comparison", "比较方式", ["长度", "字典序"])] : []),
    ],
    action: "逐项比较",
    run(v) {
      const q = readItems(v),
        rows = [];
      if (!q.length) return output("null", [step("队列为空，返回 null。", start + 1, start + 1)]);
      let best = 0;
      rows.push(step("用第一个元素作为当前最大项。", start + 3, start + 3, q, [best]));
      for (let i = 1; i < q.length; i++) {
        const wins = v.comparison === "字典序" ? q[i] > q[best] : q[i].length > q[best].length;
        const old = best;
        if (wins) best = i;
        rows.push(
          step(
            `比较「${q[i]}」和「${q[old]}」，保留「${q[best]}」。`,
            start + 4,
            wins ? start + 6 : start + 5,
            q,
            [best],
          ),
        );
      }
      rows.push(step("返回当前最大项。", start + 10, start + 10, q, [best]));
      return output(q[best], rows, q);
    },
  });
}
export const deques = [
  addArray("first"),
  addArray("last"),
  removeArray("first"),
  removeArray("last"),
  ...resizing,
  ...Object.keys(readRanges.array).map((op) => readExercise("array", op)),
  linkedMutation("first", false),
  linkedMutation("last", false),
  linkedMutation("first", true),
  linkedMutation("last", true),
  ...Object.keys(readRanges.linked).map((op) => readExercise("linked", op)),
  maxExercise(false),
  maxExercise(true),
  exercise({
    id: "integer-comparator",
    title: "整数比较器的返回值",
    path: maxPath,
    start: 17,
    end: 22,
    summary:
      "这个私有比较器直接做 Integer 减法。构造函数另行保存调用者传入的比较器。这里单独观察相减与 32 位溢出。",
    fields: [
      number("left", "左整数", 7, -2147483648, 2147483647),
      number("right", "右整数", 3, -2147483648, 2147483647),
    ],
    action: "计算比较值",
    run(v) {
      const a = integer(v.left),
        b = integer(v.right),
        result = (a - b) | 0;
      return output(result, [
        step(a + " − " + b + " 作为 int 返回 " + result + "。", 19, 20, [a, b, result], [2]),
      ]);
    },
  }),
  exercise({
    id: "size-comparator",
    title: "按队列长度比较",
    path: maxPath,
    start: 8,
    end: 16,
    summary: "getSizeComparator 返回按规模比较两个 MaxArrayDeque61B 的比较器。比较结果保留实际长度差。",
    fields: [items("A,B,C"), field("other", "第二个队列", "X,Y")],
    action: "比较长度",
    run(v) {
      const a = readItems(v).length,
        b = list(v.other).length;
      return output(a - b, [
        step("创建长度比较器。", 14, 15, [a, b]),
        step(`${a} − ${b} = ${a - b}。`, 9, 10, [a, b], [0, 1]),
      ]);
    },
  }),
];
