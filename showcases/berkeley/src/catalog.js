export const courses = {
  cs61a: {
    code: "CS61A",
    language: "Python",
    subject: "程序的结构与解释",
    repo: "SZUtwistzz/UCB_cs61a",
    revision: "2706c3273f88314a03fb33b9c3739d3c2b5e8b80",
    opener: "ants",
    legacyOpening: { assignment: "cats", question: "minimum-mewtations" },
    items: [
      ["hw01", "HW 01", "函数与算术"],
      ["hw02", "HW 02", "高阶函数"],
      ["hw03", "HW 03", "数位递归"],
      ["hw04", "HW 04", "数据抽象"],
      ["hw06", "HW 06", "对象与链表"],
      ["hw07", "HW 07", "Scheme"],
      ["lab00", "Lab 00", "Python 入门"],
      ["lab01", "Lab 01", "流程控制"],
      ["lab02", "Lab 02", "函数组合"],
      ["lab03", "Lab 03", "列表与递归"],
      ["lab04", "Lab 04", "字典与抽象"],
      ["lab05", "Lab 05", "迭代器与树"],
      ["lab07", "Lab 07", "继承与链表"],
      ["hog", "Hog", "骰子策略"],
      ["cats", "Cats", "打字与纠错"],
      ["ants", "Ants", "对象协作"],
    ],
  },
  cs61b: {
    code: "CS61B",
    language: "Java",
    subject: "数据结构",
    repo: "SZUtwistzz/UCB_cs61b",
    revision: "7a797bfd37d66d48a11e62ddf758784ff136193b",
    opener: "proj2a",
    legacyOpening: { assignment: "proj1c", question: "guitar-string" },
    items: [
      ["hw0a", "HW 0A", "Java 语法"],
      ["hw0b", "HW 0B", "集合与映射"],
      ["hw2", "HW 2", "网格渗流"],
      ["lab01", "Lab 01", "算术调试"],
      ["lab02", "Lab 02", "分阶段调试"],
      ["lab03", "Lab 03", "调试进阶"],
      ["lab04", "Lab 04", "Git"],
      ["lab05", "Lab 05", "并查集"],
      ["lab06", "Lab 06", "BSTMap"],
      ["lab07", "Lab 07", "红黑树"],
      ["lab08", "Lab 08", "哈希表"],
      ["lab09", "Lab 09", "生命游戏"],
      ["lab10", "Lab 10", "方块消行"],
      ["proj0", "Project 0", "滑动与合并"],
      ["proj1a", "Project 1A", "链表队列"],
      ["proj1b", "Project 1B", "数组队列"],
      ["proj1c", "Project 1C", "吉他弦"],
      ["proj2a", "Project 2A", "历年词频"],
      ["proj2b", "Project 2B", "词义图"],
      ["proj2c", "Project 2C", "查询与排名"],
      ["proj3", "Project 3", "世界生成"],
    ],
  },
};

export const statusNames = {
  ready: "已实现",
  partial: "部分实现",
  debug: "调试记录",
  course: "课程示例",
  todo: "待补",
};

export const groups = [
  { key: "hw", label: "HW", accepts: (id) => id.startsWith("hw") },
  { key: "lab", label: "Lab", accepts: (id) => id.startsWith("lab") },
  { key: "project", label: "Project", accepts: (id) => !id.startsWith("hw") && !id.startsWith("lab") },
];

export const coursePath = (key) => "/projects/" + key + "/";

export function locationFor(key, assignment, question) {
  const base = coursePath(key);
  if (!assignment) return base;
  const params = new URLSearchParams({ assignment });
  if (question) params.set("question", question);
  return base + "?" + params;
}

export function readLocation(url) {
  const key = /(?:^|\/)cs61b(?:\/|$)/i.test(url.pathname) ? "cs61b" : "cs61a";
  const course = courses[key];
  const chosen = url.searchParams.get("assignment");
  const requested = url.searchParams.get("question");
  const fallback = requested ? course.legacyOpening.assignment : course.opener;
  const assignment = course.items.some(([id]) => id === chosen) ? chosen : fallback;
  return { key, assignment, requested };
}

export function githubLink(course, path, start, end = start, revision = course.revision) {
  if (!path) return "https://github.com/" + course.repo;
  const fragment = start > 0 ? "#L" + start + (end > start ? "-L" + end : "") : "";
  return (
    "https://github.com/" +
    course.repo +
    "/blob/" +
    revision +
    "/" +
    path.split("/").map(encodeURIComponent).join("/") +
    fragment
  );
}
