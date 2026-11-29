import assert from "node:assert/strict";
import test from "node:test";

let courses = {};
try {
  courses = (await import("../src/content/java-coursework.js")).default;
} catch (error) {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
}

function run(course, id, overrides = {}) {
  const question = courses[course]?.find((item) => item.id === id);
  assert.ok(question, `missing ${course}/${id}`);
  const initial = Object.fromEntries(question.fields.map(({ key, value }) => [key, value]));
  return question.run({ ...initial, ...overrides });
}

test("all thirteen assignments open with a real example and every trace points into its source excerpt", () => {
  const labs = Array.from({ length: 10 }, (_, i) => "lab" + String(i + 1).padStart(2, "0"));
  assert.deepEqual(Object.keys(courses).sort(), ["hw0a", "hw0b", "hw2", ...labs].sort());
  for (const [course, questions] of Object.entries(courses)) {
    assert.ok(questions.length);
    assert.equal(new Set(questions.map((q) => q.id)).size, questions.length, course);
    for (const q of questions) {
      assert.ok(q.path && q.title && q.summary && q.start >= 1 && q.end >= q.start, q.id);
      assert.ok(["ready", "partial", "course", "todo", "debug"].includes(q.status), q.id);
      if (!q.run) continue;
      const output = run(course, q.id);
      assert.ok(output.result.length > 0 && output.steps.length > 0, q.id);
      for (const step of output.steps) {
        const [first, last] = step.lines;
        const ref = step.path
          ? q.related?.find((r) => r.path === step.path && r.revision === step.revision)
          : q;
        assert.ok(
          ref && first >= ref.start && last >= first && last <= ref.end,
          `${course}/${q.id} ${step.lines}`,
        );
        if (step.cells)
          assert.ok(
            step.cells.every((cell) => typeof cell === "string"),
            q.id,
          );
        if (step.active)
          assert.ok(
            step.active.every((i) => i >= 0 && i < step.cells.length),
            q.id,
          );
      }
    }
  }
});

test("the fixed triangle grows one star at a time and always prints five rows", () => {
  const { result, steps } = run("hw0a", "star-triangle");
  assert.equal(result, "*\n**\n***\n****\n*****");
  assert.equal(steps.filter((s) => s.lines.includes(9)).length, 15);
});

test("quadrant distinguishes the origin from the source’s fallback for other points on an axis", () => {
  for (const [x, y, expected] of [
    [0, 0, 0],
    [0, 3, 4],
    [-2, 0, 4],
    [-2, 3, 2],
    [-2, -3, 3],
  ]) {
    assert.equal(run("hw0a", "quadrant", { x: String(x), y: String(y) }).result, String(expected));
  }
});

test("string exercises index Java UTF-16 code units and concatenate in traversal order", () => {
  assert.equal(run("hw0a", "stutter", { word: "ab" }).result, "aabb");
  assert.equal(run("hw0a", "print-indexed", { word: "abc" }).result, "a2b1c0");
  assert.equal(run("hw0a", "stutter", { word: "😀" }).result, "\ud83d\ud83d\ude00\ude00");
});

test("the three online self-checks link their predictions to Berkeley's pinned class files", () => {
  for (const [id, className] of [
    ["confusing", "Confusing"],
    ["number-total", "NumberTotal"],
    ["if-else-mystery", "IfElseMystery1"],
  ]) {
    const q = courses.hw0a.find((item) => item.id === id);
    assert.equal(q.status, "course");
    assert.equal(q.sourceRepo, "Berkeley-CS61B/skeleton-sp25");
    assert.equal(q.revision, "209b8601aaad8646440d5814e8acb46dddd5b27e");
    assert.equal(q.path, "hw0a/src/" + className + ".java");
    assert.equal(q.sourceLabel, "查看课程题面");
    assert.ok(q.related.some((link) => link.url?.includes("SZUtwistzz/UCB_cs61b")));
  }
});

test("Confusing traces nested calls and checks the number of printed lines", () => {
  const main = run("hw0a", "confusing", { entry: "main", prediction: "11" });
  const order = [1, 1, 2, 3, 1, 1, 2, 1, 2, 3, 1];
  assert.deepEqual(main.cells, order.map((i) => "I am method " + i + "."));
  assert.match(main.result, /预测正确/);
  assert.deepEqual(main.steps.filter((s) => [11, 15, 19].includes(s.lines[0]))
    .map((s) => s.lines[0]), order.map((i) => [11, 15, 19][i - 1]));
  assert.equal(run("hw0a", "confusing", { entry: "method3" }).cells.length, 4);
  assert.match(run("hw0a", "confusing", { entry: "method1", prediction: "2" }).result, /实际/);
});

test("numberTotal halves the current total and stops before printing a sixth row", () => {
  const lines = ["24 1", "22 2", "19 3", "15 4", "10 5", "没有输出"];
  for (const [i, expected] of lines.entries()) {
    const out = run("hw0a", "number-total", { iteration: String(i + 1), prediction: expected });
    assert.match(out.result, /预测正确/);
    assert.equal(out.cells.at(-1), i === 5 ? "10 5" : expected);
    assert.equal(out.steps.at(-1).lines[0], i === 5 ? 12 : 14);
  }
});

test("ifElseMystery checks all four calls including equality in both conditions", () => {
  for (const [call, expected, line] of [
    ["(3, 20)", "13 21", 23], ["(4, 5)", "5 6", 24],
    ["(5, 5)", "6 5", 25], ["(6, 10)", "7 11", 26],
  ]) {
    const out = run("hw0a", "if-else-mystery", { call, prediction: expected });
    assert.match(out.result, /预测正确/);
    assert.equal(out.cells.at(-1), expected);
    assert.equal(out.steps[0].lines[0], line);
  }
});

test("the optional BST complexity quiz exposes all seven course questions and sources", () => {
  const q = courses.lab06.find((item) => item.id === "asymptotics");
  assert.equal(q.evidenceOnly, true);
  assert.equal(q.sourceLabel, "查看仓库说明");
  assert.deepEqual(q.evidenceQuestions.map((item) => item.answer), [
    "不成立", "不成立", "不成立", "成立", "成立", "不成立", "最好 Θ(1)，最坏 Θ(N²)",
  ]);
  for (const item of q.evidenceQuestions) {
    assert.ok(item.prompt && item.explain);
    assert.ok(item.options.includes(item.answer) && new Set(item.options).size >= 2);
  }
  assert.ok(q.related.some((item) => item.url.includes("asymptotics-soln")));
});

test("the fallback menu retains its three null slots", () => {
  assert.deepEqual(run("hw0b", "take-order", { customer: "erik" }).cells, ["null", "null", "null"]);
  assert.deepEqual(run("hw0b", "take-order", { customer: "Erik" }).cells, [
    "sushi",
    "pasta",
    "avocado",
    "coffee",
  ]);
});

test("hailstone appends the terminal one and follows the two recursive branches", () => {
  assert.deepEqual(run("hw0b", "hailstone", { n: "20" }).cells, [
    "20",
    "10",
    "5",
    "16",
    "8",
    "4",
    "2",
    "1",
  ]);
  assert.deepEqual(run("hw0b", "hailstone", { n: "1" }).cells, ["1"]);
});

test("sum, min–max, and square wrap as 32-bit Java ints", () => {
  assert.equal(run("hw0b", "sum", { numbers: "2147483647, 1" }).result, "-2147483648");
  assert.equal(run("hw0b", "min-max", { numbers: "-2147483648, 2147483647" }).result, "-1");
  assert.deepEqual(run("hw0b", "squares", { numbers: "65536, -2, -2" }).cells, ["65536 → 0", "-2 → 4"]);
});

test("the list bugs use each value as a subscript and stop at the first out-of-range access", () => {
  assert.deepEqual(run("hw0b", "evens", { numbers: "1, 0, 0" }).cells, ["0"]);
  assert.match(
    run("hw0b", "evens", { numbers: "1, 2, 3, 4, 5, 6" }).result,
    /IndexOutOfBoundsException.*6/,
  );
  assert.deepEqual(run("hw0b", "common", { first: "0, 0", second: "0" }).cells, ["0", "0"]);
  assert.match(run("hw0b", "common", { first: "1", second: "0" }).result, /IndexOutOfBoundsException/);
});

test("character counts, word counts and predefined letter mapping respond to changed inputs", () => {
  assert.equal(run("hw0b", "count-char", { words: "hello world welcome", char: "o" }).result, "3");
  assert.deepEqual(run("hw0b", "count-words", { words: "map,map,tree,Map" }).cells, [
    "map → 2",
    "tree → 1",
    "Map → 1",
  ]);
  assert.equal(run("hw0b", "letter-to-num", { letter: "z" }).result, "26");
});

test("each object retains its fields and sees the latest static dessert count", () => {
  const output = run("hw0b", "dessert", { pairs: "1 2\n3 4", index: "0" });
  assert.equal(output.result, "1 2 2");
  assert.ok(output.steps.some((s) => s.label.includes("1 2 1")));
});

test("the 1x1 expected assertion and the currently closed cell are both visible", () => {
  const open = run("hw2", "one-cell", { state: "打开" });
  assert.match(open.result, /true/);
  assert.match(open.result, /false/);
  assert.match(run("hw2", "stats-loop", { n: "0" }).result, /IllegalArgumentException/);
  assert.match(run("hw2", "stats-loop", { n: "1" }).result, /循环/);
});

test("the arithmetic fix and three submitted phases distinguish correct inputs from near misses", () => {
  assert.match(run("lab01", "sum", { a: "3", b: "4" }).result, /7/);
  assert.match(run("lab02", "phase0", { answer: "39291226" }).result, /通过/);
  assert.match(run("lab02", "phase1", { answer: "0,9,3,0,8" }).result, /通过/);
  assert.match(run("lab02", "phase1", { answer: "0,9,3,1,8" }).result, /失败/);
  assert.match(run("lab02", "phase2", { answer: "-81201430" }).result, /通过/);
  assert.match(run("lab02", "phase2", { answer: "3.5" }).result, /NumberFormatException/);
});

test("the four adventure stages follow the skeleton’s failures rather than returning repaired results", () => {
  assert.match(
    run("lab03", "palindrome", { digits: "606" }).result,
    /StringIndexOutOfBoundsException.*3/,
  );
  assert.match(run("lab03", "bee-count").result, /NullPointerException/);
  assert.match(run("lab03", "species", { ref: "空名单", names: "" }).result, /ArithmeticException/);
  assert.match(run("lab03", "machine", { first: "1,-10,3", second: "0,20,5" }).result, /-17/);
  assert.match(run("lab03", "puzzle").result, /RuntimeException/);
});

test("incomplete structures expose test expectations and the missing implementation", () => {
  assert.match(run("lab05", "union").result, /find\(0\).*1[\s\S]*-1/);
  assert.match(run("lab06", "put").result, /hi0.*1/);
  assert.match(run("lab07", "rotate-right").result, /9.*null/);
  assert.match(run("lab08", "contains-key").result, /true/);
  assert.match(run("lab08", "resize", { count: "12" }).result, /等于|无需/);
  assert.match(run("lab08", "resize", { count: "13" }).result, /扩容/);
});

test("Life updates from a snapshot, returns to a blinker after two generations, and clips edges", () => {
  const board = "000\n111\n000";
  assert.deepEqual(
    run("lab09", "next-generation", { board, generations: "1" }).cells.join(""),
    "010010010",
  );
  assert.deepEqual(
    run("lab09", "next-generation", { board, generations: "2" }).cells.join(""),
    "000111000",
  );
  assert.equal(run("lab09", "neighbors", { board: "100\n000\n001", x: "0", y: "0" }).result, "0");
});

test("Life saves rectangular boards top first, while its loader compares characters to integer one", () => {
  assert.equal(
    run("lab09", "save-board", { board: "010\n011\n100\n010" }).result,
    "3 4\n010\n011\n100\n010\n",
  );
  assert.equal(run("lab09", "load-board", { file: "3 2\r\n010\r\n101\r\n" }).cells.join(""), "000000");
  assert.match(
    run("lab09", "load-board", { file: "3 1\n01" }).result,
    /StringIndexOutOfBoundsException/,
  );
});

test("line clearing rechecks the shifted row and leaves the partially filled row at the bottom", () => {
  const board = "0001100000\n1111111111\n1111111111";
  const output = run("lab10", "clear-lines", { board, score: "10" });
  assert.deepEqual(output.cells.join(""), "000000000000000000000001100000");
  assert.match(output.result, /2 行[\s\S]*810/);
  assert.equal(output.steps.filter((s) => s.lines[0] === 167).length, 2);
});

test("the Java switch falls through for one, two, three or four lines and adds zero otherwise", () => {
  for (const lines of [0, 1, 2, 3, 4, 5]) {
    assert.equal(
      run("lab10", "score", { lines: String(lines), score: "6" }).result,
      lines > 0 && lines <= 4 ? "806" : "6",
    );
  }
});

test("course assertions can step into the actual stub without losing the evidence location", () => {
  for (const [assignment, id, stub, line] of [
    ["hw2", "one-cell", "hw2/src/Percolation.java", 32],
    ["lab05", "union", "lab05/src/UnionFind.java", 34],
    ["lab06", "put", "lab06/src/BSTMap.java", 3],
    ["lab07", "rotate-right", "lab07/src/RedBlackTree.java", 65],
    ["lab08", "contains-key", "lab08/src/hashmap/MyHashMap.java", 70],
  ]) {
    const out = run(assignment, id);
    assert.ok(
      out.steps.some((s) => s.path === stub && s.lines[0] <= line && s.lines[1] >= line),
      id,
    );
  }
});

test("the file loader follows Java splitting and does not invent missing rows", () => {
  assert.match(
    run("lab09", "load-board", { file: "3   \n000" }).result,
    /ArrayIndexOutOfBoundsException/,
  );
  const shortFile = run("lab09", "load-board", { file: "2 3\n01" });
  assert.deepEqual(shortFile.cells, ["null", "null", "null", "null", "0", "0"]);
  const lowCodePoint = run("lab09", "load-board", { file: "2 2\n\u00010\n00" });
  assert.deepEqual(lowCodePoint.cells, ["0", "0", "1", "0"]);
});

test("course multigeneration and persistence fixtures produce the checked-in values", () => {
  const board = "1111\n0001\n0101\n0101";
  const expectations = ["0111100100010000", "0111010100000000", "0101010100000000"];
  for (const [i, wanted] of expectations.entries()) {
    assert.equal(
      run("lab09", "next-generation", { board, generations: String(i + 1) }).cells.join(""),
      wanted,
    );
  }
  const { result } = run("lab03", "puzzle", { answer: "0" });
  assert.match(result, /1708015833/);
  assert.match(run("lab03", "puzzle", { answer: "1708015833" }).result, /通过/);
});
