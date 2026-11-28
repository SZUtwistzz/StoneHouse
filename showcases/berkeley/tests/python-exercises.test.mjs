import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import catalog from "../src/content/python.js";

const sourceRoot = process.env.CS61A_SOURCE_ROOT;
const find = (key, id) => catalog[key].find((entry) => entry.id === id);
const run = (key, id, values = {}) => find(key, id).run(values);

test("all 16 assignments, source locations, runnable defaults and public prediction options", () => {
  const keys =
    "hw01 hw02 hw03 hw04 hw06 hw07 lab00 lab01 lab02 lab03 lab04 lab05 lab07 hog cats ants".split(" ");
  assert.deepEqual(Object.keys(catalog).sort(), keys.sort());
  const files = new Map();
  const packed = sourceRoot
    ? null
    : JSON.parse(
        readFileSync(
          new URL("../public/projects/course-assets/source/cs61a.json", import.meta.url),
          "utf8",
        ),
      );
  function checkLines(path, [start, end]) {
    assert.equal(typeof path, "string");
    assert.ok(!path.startsWith("/") && !path.includes(".."));
    if (!files.has(path)) {
      const raw = sourceRoot ? readFileSync(join(sourceRoot, path), "utf8") : packed[path];
      assert.equal(typeof raw, "string", path);
      files.set(path, raw.split(/\r?\n/u));
    }
    const lines = files.get(path);
    assert.ok(
      Number.isInteger(start) &&
        Number.isInteger(end) &&
        start > 0 &&
        end >= start &&
        end <= lines.length,
      `${path} #${start}-${end}`,
    );
    assert.ok(
      lines.slice(start - 1, end).some((x) => x.trim()),
      `${path} #${start}-${end} is blank`,
    );
  }
  let prompts = 0;
  for (const [k, items] of Object.entries(catalog)) {
    assert.equal(new Set(items.map((q) => q.id)).size, items.length, k);
    for (const q of items) {
      checkLines(q.path, [q.start, q.end]);
      if (q.initialSource) checkLines(q.initialSource.path || q.path, q.initialSource.lines);
      for (const ref of q.related || []) if (ref.path) checkLines(ref.path, [ref.start, ref.end]);
      assert.ok(["ready", "debug", "partial", "course", "todo"].includes(q.status));
      if (!q.run) {
        assert.ok(["todo", "partial", "course"].includes(q.status), q.id);
        continue;
      }
      const field = q.fields.find((f) => f.key === "case");
      const sets = field ? field.options.map((value) => ({ case: value })) : [{}];
      if (field) prompts += sets.length;
      for (const values of sets) {
        const traces = q.run(values);
        assert.equal(typeof traces.result, "string", q.id);
        assert.ok(!traces.invalid && traces.steps.length, `${k}/${q.id}: ${traces.result}`);
        for (const s of traces.steps) {
          checkLines(s.path || q.path, s.lines);
          assert.equal(typeof s.label, "string");
          assert.ok(
            s.cells.every((c) => typeof c === "string"),
            q.id,
          );
          assert.ok(
            s.active.every((i) => Number.isInteger(i) && i >= 0 && i < s.cells.length),
            q.id,
          );
        }
      }
    }
  }
  assert.equal(prompts, 205);
});

test("approved examples, Unicode edits, limits and teaching/scaffold status", () => {
  const opener = run("cats", "minimum-mewtations");
  assert.equal(opener.result, "1");
  assert.deepEqual(opener.alignment, {
    left: ["c", "", "t"],
    right: ["c", "a", "t"],
    ops: ["match", "insert", "match"],
  });
  assert.equal(opener.steps[0].typed, "t");
  assert.equal(opener.steps[0].target, "at");
  assert.deepEqual(opener.steps[0].lines, [260, 263]);
  assert.equal(opener.steps.at(-1).typed, "ct");
  assert.equal(opener.steps.at(-1).target, "cat");
  assert.match(opener.steps.at(-1).label, /返回 1/u);
  assert.ok([266, 267, 268, 271].every((n) => opener.steps.some((s) => s.lines[0] === n)));
  assert.equal(run("cats", "minimum-mewtations", { typed: "", target: "abcd", limit: "0" }).distance, 4);
  const clipped = run("cats", "minimum-mewtations", { typed: "abc", target: "xyz", limit: "0" });
  assert.equal(clipped.distance, 1);
  assert.equal(clipped.exceeded, true);
  assert.equal(clipped.alignment, null);
  assert.deepEqual(run("cats", "minimum-mewtations", { typed: "猫😀", target: "猫🐈" }).alignment.ops, [
    "match",
    "replace",
  ]);
  assert.equal(run("cats", "minimum-mewtations", { typed: "x".repeat(33) }).invalid, true);
  assert.equal(run("cats", "minimum-mewtations", { limit: "-1" }).invalid, true);
  assert.equal(run("hw03", "num-eights").result, "2");
  assert.equal(run("hw04", "balanced").result, "True");
  assert.equal(find("hw04", "total-mass").status, "course");
  assert.equal(run("hw04", "balanced", { right: "2" }).result, "False");
  assert.equal(run("hw04", "balanced", { left: "2,3" }).invalid, true);
  assert.equal(
    run("hw06", "vending-machine").result,
    "Here is your candy and $2 change.  库存 0，余额 $0",
  );
  assert.equal(run("hw07", "cddr", { items: "'(a b (c d))" }).result, "((c d))");
  assert.equal(run("hw07", "cddr", { items: "(a (b)" }).invalid, true);
  assert.equal(find("hw07", "cadr").status, "todo");
  assert.equal(find("hw07", "cddr").status, "course");
  assert.equal(run("lab00", "twenty-twenty-five", { guess: "2025" }).result, "2025 · 预测正确");
  assert.ok(!run("lab00", "twenty-twenty-five").initial.result.includes("2025"));
  assert.equal(run("lab01", "double-eights-loop", { n: "18" }).result, "循环停滞 · n = 1，count = 1");
  assert.equal(run("lab01", "double-eights-loop", { n: "888" }).result, "False");
  assert.equal(run("lab02", "composite-identity").result, "False");
  assert.equal(run("lab03", "make-onion", { limit: "1" }).result, "False");
  assert.equal(run("lab03", "make-onion", { limit: "2" }).result, "True");
  assert.equal(run("lab04", "buy").result, "[2 apples][1 orange]");
  assert.ok(run("lab05", "sprout-leaves").steps.some((s) => s.treePath?.length && s.lines[1] === 162));
  assert.equal(run("lab07", "free-checking").result, "8 → 6 → 3");
  assert.equal(run("hog", "roll-dice").result, "1");
  assert.equal(run("hog", "roll-dice").steps.length, 4);
  assert.equal(run("ants", "thrower-range", { pos: "3" }).result, "命中第 3 格的蜜蜂");
  assert.equal(run("ants", "thrower-range", { pos: "4" }).result, "None · 没有可选目标");
  assert.equal(
    run("ants", "laser-ant", { targets: "8 蜂 2", previous: "2" }).result,
    "8格·蜂 2.125 · 有效射击 3 次",
  );
  assert.equal(run("lab03", "close", { s: "0 0", k: "0" }).result, "2");
  assert.equal(run("lab05", "partial-reverse", { s: "8 ".repeat(1000) }).invalid, true);
  assert.equal(run("hw02", "make-repeater", { fn: "平方", n: "19", x: "5" }).invalid, true);
  assert.ok(!run("hw01", "a-plus-abs-b").invalid);
  assert.match(run("hw01", "a-plus-abs-b").result, /TypeError/u);
});

test(
  "browser mirrors agree with the original CPython submission",
  { skip: !sourceRoot, timeout: 30000 },
  (t) => {
    const cases = [];
    const numeric = (s) => Number.parseFloat(s);
    const truth = (s) => s === "True";
    const array = (s) => JSON.parse(s);
    const identity = (s) => s;
    const unquote = (s) => (s.startsWith("'") && s.endsWith("'") ? s.slice(1, -1) : s);
    function add(key, id, values, method, args, project = numeric) {
      const q = find(key, id);
      cases.push({ path: q.path, method, args, output: q.run(values), project, id });
    }
    for (const [a, b] of [
      ["ct", "cat"],
      ["cat", "ct"],
      ["rlog", "log"],
      ["", "abcd"],
      ["pearl", ""],
      ["ab", "xy"],
      ["", ""],
      ["😀x", "😀猫"],
      ["sa", "ass"],
      ["cat", "cat"],
    ]) {
      for (const k of [0, 1, 2, 4]) {
        const v = { typed: a, target: b, limit: String(k) };
        add("cats", "minimum-mewtations", v, "minimum_mewtations", [a, b, k], (_s, r) => r.distance);
        add("cats", "feline-fixes", v, "feline_fixes", [a, b, k]);
      }
    }
    for (const [typed, target] of [
      ["", ""],
      ["", "a"],
      ["one", ""],
      ["a b c", "a b"],
      ["one two", "one x"],
      ["\ufeff", "\ufeff"],
      ["🐈 cat", "🐈 CaT"],
    ])
      add("cats", "accuracy", { typed, target }, "accuracy", [typed, target]);
    for (const typed of ["😀😀", "hello world", ""])
      add("cats", "wpm", { typed, elapsed: "15" }, "wpm", [typed, 15]);
    for (const p of ["A, Pup!", "A dog's day", "pups", "", "PUP"])
      add(
        "cats",
        "about",
        { paragraph: p, subject: "dog pup" },
        "check_about",
        [["dog", "pup"], p],
        truth,
      );
    for (const t of [
      ["a", "a b"],
      ["a x c", "a b"],
      ["a b c", "a b"],
      ["", ""],
    ])
      add("cats", "report-progress", { typed: t[0], target: t[1], user: "2" }, "progress", [
        t[0].split(" ").filter(Boolean),
        t[1].split(" ").filter(Boolean),
        2,
      ]);
    for (const [typed, choices, k] of [
      ["ct", "cat cot", 2],
      ["cot", "cat cot", 2],
      ["x", "abc def", 0],
      ["x", "", 1],
    ])
      add(
        "cats",
        "autocorrect",
        { typed, choices, limit: String(k) },
        "fix_word",
        [typed, choices.split(" ").filter(Boolean), "minimum_mewtations", k],
        unquote,
      );
    for (const n of [0, 8, 808, 88888888, 3464660003, Number.MAX_SAFE_INTEGER]) {
      add("hw03", "num-eights", { n: String(n) }, "num_eights", [n]);
      add("hw03", "digit-distance", { n: String(n) }, "digit_distance", [n]);
    }
    for (const n of [0, 1, 5, 15, 100, 200])
      add("hw03", "count-coins", { total: String(n) }, "count_coins", [n]);
    for (const n of [0, 3, 5, 10]) {
      add("hw02", "product", { n: String(n), term: "平方" }, "prod", [n, "square"]);
      add("hw02", "accumulate", { n: String(n), fuse: "相加再加一", start: "2" }, "fold", [n, 2]);
    }
    for (const data of [[], [1, [2, [3]], 4], [1.5, [2.5]]])
      add("hw04", "deep-map", { data: JSON.stringify(data) }, "map_nested", [data], array);
    for (const [a, left, b, right] of [
      [1, 2, 2, 1],
      [1, 2, 2, 2],
      [
        4,
        [
          [1, 2],
          [2, 1],
        ],
        2,
        [
          [5, 1],
          [
            1,
            [
              [2, 3],
              [3, 2],
            ],
          ],
        ],
      ],
    ]) {
      add(
        "hw04",
        "balanced",
        {
          leftLen: String(a),
          rightLen: String(b),
          left: JSON.stringify(left),
          right: JSON.stringify(right),
        },
        "balance",
        [
          [
            [a, left],
            [b, right],
          ],
        ],
        truth,
      );
    }
    for (const [name, price, ops] of [
      ["tea", 3, [["restock", 1], ["add_funds", 5], ["vend"]]],
      ["x", 2, [["add_funds", 3], ["vend"]]],
      ["soda", 6, [["restock", 1], ["add_funds", 2], ["vend"]]],
    ])
      add(
        "hw06",
        "vending-machine",
        { name, price: String(price), commands: ops.map((x) => x.join(" ")).join("\n") },
        "vending",
        [name, price, ops],
        identity,
      );
    for (const [a, b] of [
      [2, -3],
      [-1, 4],
    ])
      add("hw01", "a-plus-abs-b", { a: String(a), b: String(b) }, "a_plus_abs_b", [a, b], identity);
    for (const n of [0, 8, 88, 888])
      add("lab01", "double-eights-loop", { n: String(n) }, "double_eights", [n], truth);
    for (const [x, y, n] of [
      [1, 4, 1],
      [1, 4, 2],
      [5, 25, 3],
      [5, 25, 4],
      [5, 5, 0],
    ])
      add(
        "lab03",
        "make-onion",
        { x: String(x), y: String(y), limit: String(n) },
        "onion",
        [x, y, n],
        truth,
      );
    add(
      "lab04",
      "closer-city",
      { a: "0,0", b: "2,0", point: "1,0" },
      "closest",
      [
        [0, 0],
        [2, 0],
        [1, 0],
      ],
      identity,
    );
    for (const s of [[], [1, 2, 2, 2], [0, 0, 1, 3], [3, 1, 2, 1, 2, 7]]) {
      add("lab03", "close-list", { s: s.join(" "), k: "0" }, "close_list", [s, 0], array);
      add("lab05", "partial-reverse", { s: s.join(" "), start: "2" }, "reverse", [s, 2], array);
      add("lab05", "repeated", { s: s.join(" "), k: "2" }, "iter_repeat", [s, 2]);
      add("lab05", "count-occurrences", { s: s.join(" "), n: "3", x: "2" }, "iter_count", [s, 3, 2]);
    }
    for (const [balance, amounts] of [
      [10, [2, 2, 2]],
      [20, [100, 3, 3, 3, 3, 5]],
      [10, [12, 0, 10]],
    ])
      add(
        "lab07",
        "free-checking",
        { balance: String(balance), amounts: amounts.join(" ") },
        "checking",
        [balance, amounts],
        identity,
      );
    for (const goal of [5, 10.25, 11, 100])
      add("lab07", "time-to-retire", { balance: "10", goal: String(goal) }, "retire", [10, goal]);
    for (const seq of [[1], [2, 1, 5], [1, 6], [2, 3, 4]]) {
      const serial = seq.join(" ");
      for (const n of [0, 1, 3, 10]) {
        if (n) add("hog", "roll-dice", { seq: serial, n: String(n) }, "roll", [n, seq]);
        const v = { seq: serial, n: String(n), score: "7", opp: "23" };
        add("hog", "take-turn", v, "turn", [n, 7, 23, seq]);
        add("hog", "sus-update", v, "update", [n, 7, 23, seq]);
      }
      add("hog", "make-averaged", { seq: serial, samples: "17", n: "3" }, "avg_dice", [seq, 17, 3]);
      add("hog", "max-scoring-num-rolls", { seq: serial, samples: "17" }, "best_dice", [seq, 17]);
      add(
        "hog",
        "play",
        { seq: serial, goal: "20", p0: "固定 3 颗", p1: "固定 5 颗", rule: "含 Sus Fuss" },
        "play_fixed",
        [3, 5, seq, 20, true],
        (s) => s.slice(1, -1).split(",").map(Number),
      );
    }
    for (const [score, opp, k, n] of [
      [7, 23, 11, 6],
      [7, 23, 19, 6],
      [10, 0, 1, 1],
      [99, 80, 9, 4],
    ]) {
      const v = { score: String(score), opp: String(opp), threshold: String(k), n: String(n) };
      add("hog", "boar-strategy", v, "boar_strategy", [score, opp, k, n]);
      add("hog", "sus-strategy", v, "sus_strategy", [score, opp, k, n]);
    }
    for (const kind of ["短程", "长程", "普通"])
      for (const hive of [true, false])
        for (const n of [0, 3, 4, 5, 8, ...(hive ? [9] : [])]) {
          const v = { kind, pos: String(n), end: hive ? "末格连接蜂巢" : "末格没有入口" };
          add(
            "ants",
            kind === "普通" ? "nearest-bee" : "thrower-range",
            v,
            "target",
            [kind, n, hive],
            (s) => s.startsWith("命中"),
          );
        }
    for (const hit of [0, 1, 3, 7])
      add(
        "ants",
        "fire-ant",
        { health: "3", hit: String(hit), bees: "2 5 9" },
        "reflected",
        [3, hit, [2, 5, 9]],
        identity,
      );
    for (const [targets, previous] of [
      [
        [
          [0, "蜂", 2],
          [3, "蜂", 2],
          [3, "蜂", 2],
          [4, "蚁", 2],
          [5, "蜂", 2],
        ],
        0,
      ],
      [[[8, "蜂", 2]], 2],
      [[[8, "蜂", 2]], 0],
    ]) {
      add(
        "ants",
        "laser-ant",
        { targets: targets.map((x) => x.join(" ")).join("\n"), previous: String(previous) },
        "laser",
        [targets, previous],
        (s) => [
          [...s.matchAll(/格·[蜂蚁] ([\d.-]+)/gu)].map((x) => +x[1]),
          +s.match(/有效射击 (\d+)/u)[1],
        ],
      );
    }
    const proc = spawnSync(
      "python3",
      ["-I", fileURLToPath(new URL("./python-reference.py", import.meta.url)), sourceRoot],
      {
        input: JSON.stringify(cases.map(({ path, method, args }) => ({ path, method, args }))),
        encoding: "utf8",
        maxBuffer: 2 * 1024 * 1024,
        timeout: 24000,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
      },
    );
    assert.equal(proc.status, 0, proc.stderr || String(proc.error));
    const references = JSON.parse(proc.stdout);
    assert.equal(references.length, cases.length);
    for (const [i, c] of cases.entries()) {
      const ref = references[i],
        context = `${c.id} ${JSON.stringify(c.args)}`;
      assert.ok(!c.output.invalid, context);
      if (ref.error)
        assert.ok(
          c.output.result.startsWith(ref.error),
          `${context}: ${ref.error} / ${c.output.result}`,
        );
      else assert.deepEqual(c.project(c.output.result, c.output), ref.value, context);
    }
    assert.ok(cases.length > 250);
    t.diagnostic(`${cases.length} comparisons with the pinned Python files`);
  },
);
