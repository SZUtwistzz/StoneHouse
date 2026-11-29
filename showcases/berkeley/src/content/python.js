import homework from "./python/homework.js";
import labs from "./python/labs.js";
import cats from "./python/cats.js";
import hog from "./python/hog.js";
import ants from "./python/ants.js";
import { byAssignment as quizzes, projectFiles } from "./python/predictions.js";

const assignments = { ...homework, ...labs, hog, cats, ants };
hog.find((question) => question.id === "roll-dice").advanceAction = true;
for (const [assignment, items] of Object.entries(quizzes)) {
  assignments[assignment] = [...assignments[assignment], ...items];
}

function reference(key, id, path, start, end, label) {
  const question = assignments[key].find((row) => row.id === id);
  question.related = [...(question.related || []), { path, start, end, label }];
}

const questionForTest = {
  ants: {
    "00": "insect-basics",
    "01": "harvester",
    "02": "place-entrance",
    "03": "nearest-bee",
    "04": "thrower-range",
    "05": "fire-ant",
    "06": "wall-ant",
    "07": "hungry-ant",
    "08": "place-two-ants",
    "08a": "container",
    "08b": "place-two-ants",
    "08c": "bodyguard",
    "09": "tank-ant",
    10: "water",
    11: "scuba-thrower",
    12: "queen-ant",
    optional1: "ninja-ant",
  },
  hog: { "00": "test-dice", "05": "play", "08": "make-averaged", "09": "max-scoring-num-rolls" },
};
for (const key of ["ants", "hog"]) {
  for (const { file, groups } of projectFiles[key]) {
    const stem = file.split("/").at(-1).replace(".py", "");
    const concept = groups.find((g) => g.kind === "concept" || g.kind === "question");
    if (concept)
      reference(
        key,
        questionForTest[key][stem],
        file,
        concept.rows[0],
        concept.rows[1],
        `课程问题 ${stem}`,
      );
  }
}
reference("cats", "memoization", "project/cats/tests/EC.py", 105, 115, "课程对装饰器的检查");
assignments.hw04.find((q) => q.id === "total-mass").related = [
  { label: "伯克利 Q2 题面", url: "https://www-inst.eecs.berkeley.edu/~cs61a/sp24/hw/hw04/" },
];
reference("hw07", "pow", "hw/hw07/tests/pow.py", 8, 11, "课程期望");
reference("hw07", "repeatedly-cube", "hw/hw07/tests/repeatedly-cube.py", 9, 14, "课程期望");
for (const [id, line] of [
  ["cddr", 9],
  ["cadr", 18],
  ["caddr", 27],
]) {
  reference("hw07", id, "hw/hw07/tests/cadr-caddr.py", line, line + 1, "课程期望");
}

const openingLines = {
  hw01: ["a-plus-abs-b", 15, 19],
  hw02: ["product", 35, 38],
  hw03: ["num-eights", 31, 36],
  hw04: ["balanced", 138, 141],
  hw06: ["vending-machine", 74, 81],
  lab00: ["twenty-twenty-five", 8, 8],
  lab01: ["falling", 18, 22],
  lab02: ["composite-identity", 17, 21],
  lab03: ["make-onion", 130, 136],
  lab04: ["buy", 31, 35],
  lab05: ["sprout-leaves", 161, 164],
  lab07: ["free-checking", 82, 86],
  hog: ["roll-dice", 27, 32],
  cats: ["minimum-mewtations", 271, 271],
  ants: ["thrower-range", 229, 232],
};
for (const [key, [id, first, last]] of Object.entries(openingLines)) {
  assignments[key].find((row) => row.id === id).initialSource = { lines: [first, last] };
}

export default assignments;
