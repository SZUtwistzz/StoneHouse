import {
  choice,
  field,
  integer,
  number,
  otherSource,
  output,
  site,
  source,
  step,
  task,
  tokens,
} from "./common.js";

const uf = "lab05/src/UnionFind.java";
const ufTest = "lab05/tests/UnionFindTest.java";
const ufState = source("当前并查集占位方法", uf, 6, 44);
const nodes = [number("a", "第一个节点", 0, 0, 9), number("b", "第二个节点", 1, 0, 9)];

export const lab05 = [
  task(
    "union",
    "等大集合的合并",
    "course",
    [ufTest, 45, 55],
    "课程测试从十个单点集合开始。等大时把第一个根连向第二个根，比较测试断言与仓库 find 的固定返回值。",
    nodes,
    (v) => {
      const a = integer(v.a, 0, 9),
        b = integer(v.b, 0, 9),
        cells = Array(10).fill("−1");
      const steps = [step(48, 49, "按课程约定，各节点均为大小为 1 的根。", cells)];
      if (a !== b) {
        cells[a] = String(b);
        cells[b] = "−2";
      }
      steps.push(
        step(
          50,
          50,
          a === b
            ? "两个参数相同，课程约定保持原状态。"
            : "按课程的等大规则将根 " + a + " 接到 " + b + "，新根大小为 2。",
          cells,
          [...new Set([a, b])],
        ),
      );
      steps.push(step(51, 51, "读取 find(" + a + ")，对照所需的根。", cells, [b]));
      steps.push(
        otherSource(uf, 32, 34, "当前 find 直接返回 -1。", ["课程预期 " + b, "当前返回 -1"], [1]),
      );
      return output("课程预期 find(" + a + ") = " + b + "，仓库当前返回 -1。", steps, cells);
    },
    { initialSource: { lines: [49, 51] }, related: [ufState] },
  ),
  task(
    "constructor",
    "初始化互不相交的单点集合",
    "todo",
    [uf, 4, 8],
    "构造器尚未分配父节点数组。按题目约定，初始时每个元素都是自己的根，集合大小为 1。",
    [number("n", "节点数", 4, 1, 12)],
    (v) => {
      const n = integer(v.n, 1, 12),
        cells = Array(n).fill("−1");
      return output(
        "课程约定有 " + n + " 个独立集合。构造器目前为空。",
        [
          step(4, 5, "每个节点独立成集。根槽位存负的集合大小。", cells),
          step(6, 8, "当前构造器中只有 TODO。"),
        ],
        cells,
      );
    },
  ),
  task(
    "size-of",
    "读取集合大小 sizeOf",
    "todo",
    [uf, 10, 14],
    "以课程用例 union(0, 1) 为例，选择一个节点并对照返回值。",
    [number("node", "查询节点", 0, 0, 3)],
    (v) => {
      const n = integer(v.node, 0, 3),
        size = n < 2 ? 2 : 1;
      return output("课程约定 sizeOf(" + n + ") = " + size + "，当前固定返回 -1。", [
        step(10, 11, "在四节点示例中只合并 0 与 1。", ["0 → 1", "根 1", "根 2", "根 3"], [n]),
        step(12, 13, "当前方法直接返回 -1。"),
      ]);
    },
    { related: [source("相等大小的合并约定", uf, 37, 43)] },
  ),
  task(
    "parent",
    "检查父节点与负的集合大小",
    "todo",
    [uf, 16, 21],
    "在 union(0, 1) 的课程约定中，0 的父节点是 1。根 1 的槽位保存 −2。",
    [number("node", "查询节点", 1, 0, 3)],
    (v) => {
      const n = integer(v.node, 0, 3),
        parents = [1, -2, -1, -1];
      return output(
        "课程约定 parent(" + n + ") = " + parents[n] + "，当前固定返回 -1。",
        [step(16, 18, "读取约定中的父数组槽位。", parents, [n]), step(19, 20, "当前源码直接返回 -1。")],
        parents,
      );
    },
  ),
  task(
    "connected",
    "判断连通性",
    "todo",
    [uf, 23, 27],
    "已知只执行过 union(0, 1)，可比较相同节点、已合并的节点和两个不同集合。",
    nodes,
    (v) => {
      const a = integer(v.a, 0, 9),
        b = integer(v.b, 0, 9),
        same = a === b || (a < 2 && b < 2);
      return output("课程约定 connected(" + a + ", " + b + ") = " + same + "，当前固定返回 false。", [
        step(23, 24, "按课程约定，0 与 1 同属一个集合，其他节点独立。", [a, b]),
        step(25, 26, "当前方法无条件返回 false。"),
      ]);
    },
  ),
  task(
    "find",
    "查根与路径压缩",
    "todo",
    [uf, 29, 35],
    "依次合并 (0,1)、(2,3)、(0,2)。按等大合并约定得到 0 → 1 → 3，查根后可直接指向 3。当前方法仅返回 −1。",
    [choice("node", "查询节点", "0", ["0", "1", "2", "3"])],
    (v) => {
      const n = Number(v.node),
        before = [1, 3, 3, -4],
        after = [...before];
      if (n !== 3) after[n] = 3;
      return output(
        "课程约定 find(" + n + ") = 3，当前固定返回 -1。",
        [
          step(29, 31, "查询前按课程规则推演的父数组。", before, [n]),
          step(29, 32, "到根后压缩所走路径。", after, [n]),
          step(33, 34, "仓库中尚无查根逻辑。"),
        ],
        after,
      );
    },
    { related: [source("课程合并序列", ufTest, 48, 55)] },
  ),
  task(
    "invalid-find",
    "越界参数的课程测试",
    "course",
    [ufTest, 24, 41],
    "四个节点的合法编号是 0 至 3。测试调用 find(10)，期望抛出 IllegalArgumentException。当前返回 −1 就会触发测试的 fail。",
    [],
    () =>
      output("课程期望 IllegalArgumentException，当前 find(10) 返回 -1。", [
        step(28, 31, "创建四个节点并尝试查询编号 10。"),
        step(32, 35, "当前实现没有抛出预期异常，会走到 fail。"),
      ]),
    { related: [ufState] },
  ),
  task(
    "self-union",
    "合并同一个节点",
    "course",
    [ufTest, 71, 81],
    "课程在四节点集合上执行 union(1,1)，随后逐个验证所有顶点仍是自己的根。",
    [],
    () =>
      output("课程预期 find(0..3) 依次为 0、1、2、3。当前 find 一律返回 -1。", [
        step(75, 77, "在单点集合上合并 1 和 1。", [0, 1, 2, 3], [1]),
        step(78, 80, "四个节点的预期代表都保持原值。", [0, 1, 2, 3]),
      ]),
  ),
  task(
    "student-tests",
    "补写路径压缩等测试",
    "todo",
    [ufTest, 83, 87],
    "课程建议核对路径压缩和其他方法。本位置仅保留了编写测试的提示。",
  ),
];

const bst = "lab06/src/BSTMap.java";
const bstTests = "lab06/tests/TestBSTMap.java";
const bstMore = "lab06/tests/TestBSTMapExtra.java";
const hash = "lab08/src/hashmap/MyHashMap.java";
const hTests = "lab08/tests/hashmap/TestMyHashMap.java";
const hMore = "lab08/tests/hashmap/TestMyHashMapExtra.java";
const bstStub = source("仓库中的 BSTMap 空类", bst, 1, 4);
const hashStub = source("仓库中的 MyHashMap 框架", hash, 64, 72);
const bstSite = site("课程 BSTMap 作业说明", "https://sp24.datastructur.es/labs/lab06/#exercise-bstmap");
const hashOption = site("课程可选练习", "https://sp24.datastructur.es/labs/lab08/#optional-exercises");

function mapExercises(kind) {
  const tree = kind === "bst";
  const tests = tree ? bstTests : hTests;
  const extra = tree ? bstMore : hMore;
  const gap = tree ? "BSTMap 在固定提交中只有空类。" : "MyHashMap 在固定提交中缺少 Map61B 方法。";
  const related = [tree ? bstStub : hashStub];
  const contract = (id, title, path, start, end, summary, fields, run, initialLines) =>
    task(id, title, "course", [path, start, end], summary + gap, fields, run, {
      related,
      ...(initialLines && { initialSource: { lines: initialLines } }),
    });
  const currentMethods = () =>
    tree
      ? otherSource(bst, 1, 4, "打开当前 BSTMap.java。只有包名和空类体，暂时无法运行这个测试。")
      : otherSource(hash, 65, 71, "当前桶工厂返回 null，Map61B 接口方法仍待实现。");
  const key = tree ? "hi0" : "hi";
  const queried = tree ? "hi" : "hashBrowns";
  const putLine = tree ? 26 : 119;
  const getLine = tree ? 28 : 121;
  const membershipStart = tree ? 89 : 68;
  const membershipPut = tree ? 91 : 74;
  const membershipEnd = tree ? 93 : 75;
  const getStart = tree ? 51 : 85;
  return [
    contract(
      "put",
      "插入键值并读取",
      tests,
      tree ? 23 : 118,
      tree ? 31 : 122,
      "从课程 put/get 用例取出一组键值。修改输入，按接口约定推演查询。",
      [field("key", "键", key), field("value", "值", "1")],
      (v) => {
        const cells = [v.key + " → " + v.value];
        return output(
          "课程预期 get(" + v.key + ") = " + v.value + "。" + gap,
          [
            step(putLine, putLine, "向空映射写入 (" + v.key + ", " + v.value + ")。", cells, [0]),
            step(getLine, getLine, "查询同一个键，课程预期读回 " + v.value + "。", cells, [0]),
            currentMethods(),
          ],
          cells,
        );
      },
      [putLine, getLine],
    ),
    contract(
      "contains-key",
      "值为 null 的键是否存在",
      tests,
      membershipStart,
      membershipEnd,
      "用例写入一个带 null 值的键。比较写入前后 containsKey 与 get 的结果。",
      [choice("when", "查询时机", "写入后", ["写入前", "写入后"]), field("query", "查询的键", queried)],
      (v) => {
        const after = v.when === "写入后",
          found = after && v.query === queried;
        const cells = after ? [queried + " → null"] : [];
        return output(
          "课程预期 containsKey(" + v.query + ") = " + found + "，get 返回 null。" + gap,
          [
            step(
              membershipPut,
              membershipPut,
              after ? "已插入键 " + queried + "，它的值是 null。" : "停在写入前，映射还是空的。",
              cells,
            ),
            step(membershipEnd, membershipEnd, "按键是否存在进行判断，结果为 " + found + "。", cells),
            currentMethods(),
          ],
          cells,
        );
      },
      [membershipPut, membershipEnd],
    ),
    contract(
      "get",
      "查询已有键与缺失键",
      tests,
      getStart,
      tree ? 62 : 92,
      "课程先查询缺失的 starChild，再插入 starChild 和 KISS。选择如今要读取的键。",
      [field("query", "查询的键", "starChild")],
      (v) => {
        const cells = ["starChild → 5", "KISS → 5"],
          value = ["KISS", "starChild"].includes(v.query) ? 5 : "null";
        return output(
          "课程预期 get(" + v.query + ") = " + value + "。" + gap,
          [
            step(
              getStart + (tree ? 2 : 1),
              getStart + (tree ? 2 : 1),
              "初次查 starChild，预期为 null。",
              [],
            ),
            step(tree ? 55 : 87, tree ? 59 : 91, "先后写入两个键，各自保存值 5。", cells),
            step(
              tree ? 59 : 90,
              tree ? 60 : 91,
              "按同一查询约定读取「" + v.query + "」，得到 " + value + "。",
              cells,
            ),
          ],
          cells,
        );
      },
    ),
    contract(
      "size",
      "插入后的键数量",
      tests,
      tree ? 65 : 101,
      tree ? 75 : 109,
      "第一次使用一个键会增加映射项数。以可编辑的短序列观察重复键覆盖的情况。",
      [field("keys", "依次写入的键", "hi, hi0, hi")],
      (v) => {
        const keys = new Set(),
          line = tree ? 69 : 103;
        const steps = [step(line - 1, line - 1, "空映射的预期大小为 0。", [])];
        for (const k of tokens(v.keys)) {
          keys.add(k);
          steps.push(
            step(line, tree ? 74 : 108, "写入 " + k + " 后，预期共有 " + keys.size + " 个键。", [
              ...keys,
            ]),
          );
        }
        return output("课程接口预期 size() = " + keys.size + "。" + gap, steps, [...keys]);
      },
    ),
    contract(
      "clear",
      "清空全部映射",
      tests,
      tree ? 23 : 45,
      tree ? 37 : 58,
      "课程用例清空 455 个映射。可调整样例规模，观察清空前后的查询结果。",
      [number("count", "示例键数", 3, 1, 20)],
      (v) => {
        const n = integer(v.count, 1, 20),
          cells = Array.from({ length: n }, (_, i) => "hi" + i);
        return output(
          "课程预期 size() = 0，原键查询结果为 null。" + gap,
          [
            step(tree ? 25 : 46, tree ? 31 : 52, "先将 " + n + " 个不同键加入示例映射。", cells),
            step(tree ? 32 : 53, tree ? 33 : 54, "调用 clear，预期项数由 " + n + " 变为 0。", []),
            step(tree ? 34 : 55, tree ? 36 : 57, "逐键核对 get 返回 null，containsKey 返回 false。", []),
          ],
          [],
        );
      },
    ),
    contract(
      "replace",
      "用同一个键覆盖旧值",
      tests,
      tree ? 97 : 131,
      tree ? 115 : 145,
      "同一个键再次写入时，新值替代旧值。观察它对映射项数的影响。",
      [
        field("key", "键", tree ? "b" : "hello"),
        field("before", "旧值", tree ? "pepper jack" : "world"),
        field("after", "新值", tree ? "provolone" : "kevin"),
      ],
      (v) => {
        const line = tree ? 112 : 142;
        return output("课程预期 get(" + v.key + ") = " + v.after + "，覆盖后键数不变。" + gap, [
          step(tree ? 102 : 136, tree ? 102 : 136, "写入原值 " + v.before + "。", [
            v.key + " → " + v.before,
          ]),
          step(line, line, "对同一键再次 put。", [v.key + " → " + v.after], [0]),
          step(line + 1, tree ? 114 : 145, "原键查询得到 " + v.after + "。", [v.key + " → " + v.after]),
        ]);
      },
    ),
    contract(
      "key-set",
      "可选 · 取出键集合",
      extra,
      tree ? 15 : 63,
      tree ? 26 : 73,
      "从一组短键读取 keySet。" +
        (tree ? "课程额外断言按升序遍历。" : "该哈希测试校验集合成员，不要求特定顺序。"),
      [field("keys", "输入键", "c, a, b, a")],
      (v) => {
        const raw = tokens(v.keys),
          keys = [...new Set(raw)];
        if (tree) keys.sort();
        return output(
          "课程预期键集合 {" + keys.join(", ") + "}。" + gap,
          [
            step(tree ? 18 : 65, tree ? 21 : 68, "建立参考集合，重复键只有一份。", raw),
            step(
              tree ? 23 : 70,
              tree ? 25 : 72,
              "核对成员" + (tree ? "和升序顺序。" : "，显示顺序仅方便阅读。"),
              keys,
            ),
          ],
          keys,
        );
      },
    ),
    contract(
      "remove",
      "可选 · 按键删除",
      extra,
      tree ? 40 : 14,
      tree ? 54 : 28,
      "从含 a、b、c、d、e 的例子中删除一个键，核对返回值与剩余成员。",
      [field("key", "要删除的键", "c")],
      (v) => {
        const before = ["a", "b", "c", "d", "e"],
          after = before.filter((key) => key !== v.key),
          value = after.length === before.length ? "null" : "a";
        return output(
          "课程预期 remove(" + v.key + ") 返回 " + value + "。剩余 {" + after.join(", ") + "}。" + gap,
          [
            step(tree ? 43 : 16, tree ? 47 : 20, "五个键均映射到 a。", before),
            step(
              tree ? 48 : 21,
              tree ? 50 : 24,
              "尝试删除「" + v.key + "」，原值为 " + value + "。",
              after,
            ),
          ],
          after,
        );
      },
    ),
  ];
}

const bMaps = mapExercises("bst");
const boundsChoices = ["成立", "不成立"];
const boundsQuestions = [
  {
    prompt: "任取一棵含 N 个键的 BST，put 的比较次数都属于 O(log N) 吗？",
    options: boundsChoices,
    answer: "不成立",
    explain: "依次插入递增键可能使树退化为单链。再插入一个更大的键，要沿链比较 N 个节点。",
  },
  {
    prompt: "put 的比较次数在所有树形下都属于 Θ(log N) 吗？",
    options: boundsChoices,
    answer: "不成立",
    explain: "Θ(log N) 同时要求对数级上界和下界，单链上一次插入可能比较 N 个节点，已经超出上界。",
  },
  {
    prompt: "put 的比较次数在所有树形下都属于 Θ(N) 吗？",
    options: boundsChoices,
    answer: "不成立",
    explain: "在高度为 Θ(log N) 的树中，新键只沿一条从根往下的路径插入。这样的输入不满足线性下界。",
  },
  {
    prompt: "只要树中有 N 个键，put 的比较次数就属于 O(N) 吗？",
    options: boundsChoices,
    answer: "成立",
    explain: "插入或更新只沿一条路径下降。即使所有键排成一条链，这条路径最多也只有 N 个已有节点。",
  },
  {
    prompt: "把 put 的比较次数写成 O(N²)，仍是有效的上界吗？",
    options: boundsChoices,
    answer: "成立",
    explain: "已有线性上界。对于 N ≥ 1，N ≤ N²，所以二次上界也成立，只是范围更宽。",
  },
  {
    prompt: "C 和 K 是不同的键。containsKey(C) 和 containsKey(K) 是否都至少需要 Ω(log N) 次比较？",
    options: boundsChoices,
    answer: "不成立",
    explain: "让两个键分别位于根和根的孩子。无论其余树有多大，这两次查找分别只需 1 次和 2 次比较。",
  },
  {
    prompt:
      "课程的 mystery 每层重新数左子树节点，再决定是否递归。按课程解答，最好和最坏时间分别是多少？",
    options: ["最好 Θ(1)，最坏 Θ(N)", "最好 Θ(1)，最坏 Θ(N²)", "最好 Θ(N)，最坏 Θ(N²)"],
    answer: "最好 Θ(1)，最坏 Θ(N²)",
    explain:
      "根的左子树为空且当场返回时，工作量是常数。沿左侧单链反复计数时，各层需要查看约 N−1、N−2、… 个节点，合计为二次量级。",
  },
];
export const lab06 = [
  ...bMaps,
  task(
    "skeleton",
    "BSTMap 类与泛型声明",
    "todo",
    [bst, 1, 4],
    "固定版本的类使用占位包名 PACKAGE_NAME，类体为空。课程需要带键和值类型参数的 BSTMap 实现 Map61B。",
    [],
    undefined,
    {
      related: [
        source("Map61B 接口", "lab06/src/Map61B.java", 3, 36),
        source("课程泛型测试", bstTests, 9, 18),
      ],
    },
  ),
  task(
    "print-in-order",
    "中序打印键 printInOrder",
    "todo",
    [bst, 1, 4],
    "课程要求按键递增顺序打印映射，并说明此方法不由自动评分测试。当前空类中没有这段遍历。",
    [],
    undefined,
    { related: [bstSite] },
  ),
  task(
    "iterator",
    "可选 · 按升序遍历键",
    "todo",
    ["lab06/src/Map61B.java", 3, 8],
    "接口继承 Iterable。课程可选练习要求迭代器按键排序，BSTMap 尚未声明迭代器。",
    [],
    undefined,
    {
      related: [
        bstStub,
        site(
          "课程可选练习",
          "https://sp24.datastructur.es/labs/lab06/#more-ungraded-exercises-for-bstmap",
        ),
      ],
    },
  ),
  task(
    "timing",
    "随机插入的计时记录",
    "todo",
    ["lab06/src/speedTestResults.txt", 1, 1],
    "课程程序比较 ULLMap、BSTMap、TreeMap 和 HashMap 的随机插入耗时。个人结果文件为空。",
    [],
    undefined,
    { related: [source("课程计时程序", "lab06/tests/InsertRandomSpeedTest.java", 15, 48)] },
  ),
  task(
    "asymptotics",
    "可选 · 渐进复杂度练习",
    "course",
    ["README.md", 1, 1],
    "从七个课程自查问题中选题，判断比较次数的界限，再对照树形解释。作者仓库没有这份选做题的书面答案。",
    [],
    undefined,
    {
      evidenceOnly: true,
      sourceLabel: "查看仓库说明",
      evidenceQuestions: boundsQuestions,
      related: [
        site(
          "课程渐进复杂度练习",
          "https://sp24.datastructur.es/labs/lab06/#optional-asymptotics-problems",
        ),
        site("课程参考解答", "https://sp24.datastructur.es/labs/lab06/asymptotics-soln/"),
      ],
    },
  ),
];

const red = "lab07/src/RedBlackTree.java";
const redTest = "lab07/tests/TestRedBlackTree.java";
const rbStub = (label, a, b) => ({ related: [source(label, red, a, b)] });
const role = choice("role", "查看节点", "根", ["根", "左孩子", "右孩子"]);

export const lab07 = [
  task(
    "rotate-right",
    "右旋后谁成为根？",
    "course",
    [redTest, 26, 40],
    "用例亲手把 10、9、8 连为左链，再调用 rotateRight。选择一个位置核对测试期望和仓库占位。",
    [role],
    (v) => {
      const cells = ["根 9", "左 8", "右 10"],
        index = role.options.indexOf(v.role);
      return output(
        "课程预期根 9、左孩子 8、右孩子 10。当前 rotateRight 返回 null。",
        [
          step(31, 35, "课程先把 10 的左指针连到 9，再把 9 的左指针连到 8。", ["10 ← 9 ← 8"]),
          step(37, 37, "课程对以 10 为根的子树调用右旋。"),
          step(38, 40, "读取三个断言。选中位置是" + cells[index] + "。", cells, [index]),
          otherSource(red, 63, 65, "打开右旋方法，当前返回 null。课程期望的根为 9。"),
        ],
        cells,
      );
    },
    { ...rbStub("当前右旋方法", 56, 66), initialSource: { lines: [37, 40] } },
  ),
  task(
    "rotate-left",
    "右倾红链接的左旋",
    "course",
    [redTest, 158, 193],
    "按课程用例依次插入 10 和 15。测试期望一次左旋，旋后 15 为黑根、10 为红色左孩子。",
    [role],
    (v) => {
      const cells = ["根 15（黑）", "左 10（红）", "右 null"],
        index = role.options.indexOf(v.role);
      return output(
        "课程预期" + cells[index] + "。当前 rotateLeft 返回 null。",
        [
          step(159, 161, "依次插入 10 和 15。", [10, 15]),
          step(163, 169, "课程期望右子上移，原根落到左侧。", cells, [index]),
          step(190, 192, "测试核对左旋次数为 1。", cells),
        ],
        cells,
      );
    },
    rbStub("当前左旋方法", 68, 78),
  ),
  task(
    "flip-colors",
    "翻色并恢复黑根",
    "course",
    [redTest, 109, 154],
    "在课程样例中依次插入 10、5、15，两个孩子都为红色时触发一次翻色，插入入口再把根设为黑色。",
    [role],
    (v) => {
      const cells = ["根 10（黑）", "左 5（黑）", "右 15（黑）"],
        index = role.options.indexOf(v.role);
      return output(
        "课程预期" + cells[index] + "，flipColors 调用一次。当前方法体为空。",
        [
          step(110, 113, "依次插入 10、5、15。", [10, 5, 15]),
          step(115, 121, "查看课程预期的最终节点。", cells, [index]),
          step(151, 153, "断言翻色一次，两种旋转均为零次。", cells),
        ],
        cells,
      );
    },
    rbStub("当前翻色方法", 47, 54),
  ),
  task(
    "insert",
    "插入入口与红色叶节点",
    "todo",
    [red, 90, 119],
    "插入方法的课程框架要求创建红色叶子、按二叉搜索树顺序插入以及逐层修复。当前辅助方法直接返回 null。",
    [number("key", "尝试插入的第一个键", 10)],
    (v) => {
      const k = integer(v.key);
      return output("NullPointerException，insert(" + k + ") 得到空根后尝试设置 root.isBlack。", [
        step(94, 95, "向空根插入 " + k + "。", ["root = null"]),
        step(118, 118, "辅助方法当前返回 null。", ["root = null"]),
        step(96, 96, "向空引用写 isBlack 时抛出异常。"),
      ]);
    },
    { related: [source("单节点的课程预期", redTest, 44, 71)] },
  ),
  task(
    "repairs",
    "连续旋转与翻色的测试",
    "course",
    [redTest, 197, 294],
    "选择一种课程插入序列，阅读对应断言。三节点结果均要求黑根和黑孩子，修复操作次数随顺序改变。",
    [choice("sequence", "插入顺序", "10, 5, 7", ["10, 5, 7", "10, 5, 3"])],
    (v) => {
      const both = v.sequence.endsWith("7");
      const cells = both ? ["根 7", "左 5", "右 10"] : ["根 5", "左 3", "右 10"];
      return output(
        "课程预期" + cells.join("、") + "。左旋 " + (both ? 1 : 0) + " 次，右旋 1 次，翻色 1 次。",
        [
          step(
            both ? 252 : 200,
            both ? 254 : 202,
            "按给定顺序插入 " + v.sequence + "。",
            v.sequence.split(", "),
          ),
          step(both ? 256 : 204, both ? 262 : 210, "查看课程测试的最终形状。", cells),
          step(both ? 291 : 242, both ? 293 : 244, "与断言中的修复操作计数核对。"),
        ],
        cells,
      );
    },
    rbStub("待补的递归插入", 107, 119),
  ),
  task(
    "propagation",
    "多层修复的最终结构",
    "course",
    [redTest, 298, 360],
    "课程测试给出七次插入及最终三层结构，可以逐层核对根、子树和修复次数。",
    [choice("level", "查看层", "第二层", ["根", "第二层", "第三层"])],
    (v) => {
      const tree = ["5", "2", "9", "1", "3", "7", "11"];
      const indexes = v.level === "根" ? [0] : v.level === "第二层" ? [1, 2] : [3, 4, 5, 6];
      return output(
        "课程预期所选层为 " + indexes.map((n) => tree[n]).join("、") + "。",
        [
          step(301, 307, "按 5、11、3、9、7、1、2 的顺序插入。"),
          step(309, 317, "测试注释给出层序结构。所有节点为黑色。", tree, indexes),
          step(356, 358, "课程断言左旋 3 次，右旋 4 次，翻色 4 次。"),
        ],
        tree,
      );
    },
    rbStub("递归插入的当前状态", 107, 119),
  ),
];

const hMaps = mapExercises("hash");
export const lab08 = [
  hMaps[1],
  hMaps[0],
  ...hMaps.slice(2),
  task(
    "constructors",
    "初始化桶与装载因子",
    "todo",
    [hash, 27, 43],
    "默认、只给初始容量、同时给容量和装载因子的三个构造器都留空。课程 resize 测试分别指定 16/0.75、32/0.75、64/0.5。",
    [],
    undefined,
    { related: [source("三种构造方式的课程断言", hTests, 175, 181)] },
  ),
  task(
    "bucket",
    "桶工厂与五种集合",
    "todo",
    [hash, 45, 71],
    "课程要求 createBucket 返回支持插入、删除和迭代的 Collection。切换课程参数化测试的桶类型，核对工厂约定。",
    [
      choice("kind", "课程测试的桶", "LinkedList", [
        "LinkedList",
        "ArrayList",
        "HashSet",
        "Stack",
        "ArrayDeque",
      ]),
    ],
    (v) =>
      output("课程测试可选择 " + v.kind + "，当前 createBucket 固定返回 null。", [
        step(48, 57, "检查该桶需要支持 add、remove 与 iterator。", [v.kind]),
        step(59, 65, "课程测试通过覆写工厂方法提供所选集合。", [v.kind]),
        step(65, 67, "当前类的工厂方法仍返回 null。"),
      ]),
    {
      related: [
        source("课程桶类型", "lab08/tests/hashmap/TestMyHashMapBuckets.java", 95, 103),
        source("测试中的工厂实现", "lab08/tests/hashmap/MyHashMapFactory.java", 18, 32),
      ],
    },
  ),
  task(
    "resize",
    "装载因子到达阈值时",
    "course",
    [hash, 36, 43],
    "按构造器注释计算已有键数除以桶数。课程 resize 用例检查越过阈值之后容量增长。固定提交尚未实现扩容。",
    [
      number("count", "键数", 13, 0, 100000),
      number("capacity", "桶数", 16, 1, 10000),
      choice("limit", "最大装载因子", "0.75", ["0.5", "0.75", "1"]),
    ],
    (v) => {
      const count = integer(v.count, 0, 100000),
        capacity = integer(v.capacity, 1, 10000),
        limit = Number(v.limit),
        load = count / capacity;
      const cells = ["键 " + count, "桶 " + capacity, "装载因子 " + load];
      return output(
        load > limit
          ? "装载因子 " + load + " 超过 " + limit + "，课程要求扩容。"
          : "装载因子 " + load + " 小于或等于 " + limit + "，无需扩容。",
        [
          step(36, 38, count + " ÷ " + capacity + " = " + load + "。", cells, [2]),
          step(38, 43, "依据构造约定，与最大值 " + limit + " 比较。当前构造器为空。", cells),
        ],
        cells,
      );
    },
    { related: [source("课程扩容断言", hTests, 184, 195)] },
  ),
  task(
    "collisions",
    "相同哈希值的键",
    "course",
    [hTests, 242, 317],
    "课程 Bee 键的 hashCode 恒为 −61，而 equals 比较两个整数的差是否小于 61。用两个数观察碰撞后会覆盖还是新增。",
    [number("a", "第一只 Bee 的 b", 1, -10000, 10000), number("b", "第二只 Bee 的 b", 2, -10000, 10000)],
    (v) => {
      const a = integer(v.a, -10000, 10000),
        b = integer(v.b, -10000, 10000),
        match = Math.abs(a - b) < 61;
      return output(
        "课程参考映射的两个键" +
          (match ? "相等，第二次写入覆盖原值，size = 1。" : "不同，各保留一项，size = 2。"),
        [
          step(246, 255, "依次写入两个 Bee 键。", [a, b]),
          step(305, 307, "两者的 hashCode 都返回 −61。", [-61, -61]),
          step(
            310,
            315,
            "|" + a + " − " + b + "| = " + Math.abs(a - b) + "，equals 为 " + match + "。",
            [a, b],
          ),
        ],
      );
    },
    { related: [hashStub] },
  ),
  task(
    "iterator",
    "可选 · 遍历哈希表的键",
    "todo",
    ["lab08/src/hashmap/Map61B.java", 5, 11],
    "接口继承 Iterable，课程可选挑战要求直接通过桶遍历键。个人迭代器尚未提交。",
    [],
    undefined,
    { related: [hashStub, hashOption] },
  ),
  task(
    "remove-match",
    "可选 · 键值匹配才删除",
    "todo",
    [hash, 64, 72],
    "课程另列 remove(K key, V value) 供选做。当前框架没有此重载。",
    [],
    undefined,
    { related: [hashOption] },
  ),
  ...[
    ["random-speed", "随机键插入计时", "InsertRandomSpeedTest.java", 20, 46],
    ["ordered-speed", "有序键插入计时", "InsertInOrderSpeedTest.java", 24, 46],
    ["bucket-speed", "不同桶实现的计时", "BucketsSpeedTest.java", 18, 51],
  ].map(([id, title, file, a, b]) =>
    task(
      id,
      title,
      "course",
      ["lab08/tests/speed/" + file, a, b],
      "课程提供驱动程序。固定提交中的 results.txt 为 0 字节，无法从中读取个人实测耗时。",
      [],
      undefined,
      { related: [source("个人计时记录", "lab08/src/results.txt", 1, 1)] },
    ),
  ),
];
