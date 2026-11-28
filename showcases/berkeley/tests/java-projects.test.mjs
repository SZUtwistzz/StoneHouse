import test from "node:test";
import assert from "node:assert/strict";
import projects from "../src/content/java-projects.js";

function item(project, id) {
  const entry = projects[project]?.find((row) => row.id === id);
  assert.ok(entry, `Missing exercise ${project}/${id}`);
  return entry;
}

function run(project, id, fields = {}) {
  const entry = item(project, id);
  return entry.run({ ...Object.fromEntries(entry.fields.map((f) => [f.key, f.value])), ...fields });
}

test("a column moves in order, scores only its actual merges and prevents a second merge", () => {
  for (const [column, want, score] of [
    ["2,2,2,0", ["4", "2", "空", "空"], 4],
    ["2,2,4,0", ["4", "4", "空", "空"], 4],
    ["2,2,2,2", ["4", "4", "空", "空"], 8],
    ["0,4,0,4", ["8", "空", "空", "空"], 8],
  ]) {
    const output = run("proj0", "tilt-column", { column });
    assert.deepEqual(output.cells, want);
    assert.match(output.result, new RegExp("得分 \\+" + score));
    assert.ok(output.steps.some((s) => s.lines.includes(192)));
  }
});

test("the full-board query preserves the submission’s early return for 2048", () => {
  assert.equal(run("proj0", "move-exists", { board: "2,4\n8,16" }).result, "false");
  assert.equal(run("proj0", "move-exists", { board: "2048,4\n8,16" }).result, "true");
  assert.equal(run("proj0", "game-over", { board: "2048,4\n8,16" }).result, "true");
});

test("1A reveals the commented assertions and both incomplete stages link to their real successors", () => {
  const ex = item("proj1a", "example-add-first");
  assert.equal(ex.status, "course");
  assert.deepEqual(
    run("proj1a", ex.id).steps.map((s) => s.cells),
    [["back"], ["middle", "back"], ["front", "middle", "back"]],
  );
  assert.equal(item("proj1b", "array-shell").status, "todo");
  for (const stage of ["proj1a", "proj1b"]) {
    const dest = projects[stage].map((s) => s.related).find((s) => s?.assignment === "proj1c");
    assert.ok(dest);
    item("proj1c", dest.exercise);
  }
});

test("one guitar tic removes the old front before calculating and enqueuing the decayed sum", () => {
  const output = run("proj1c", "guitar-string");
  assert.deepEqual(
    output.steps.map((s) => s.lines),
    [
      [63, 64],
      [66, 66],
      [67, 67],
    ],
  );
  assert.match(output.steps[0].label, /0\.40/);
  assert.match(output.result, /0\.2988/);
  assert.match(
    run("proj1c", "guitar-string", { samples: "-0.4,0.2", frequency: "22050" }).result,
    /-0\.0996/,
  );
  assert.match(run("proj1c", "guitar-buffer", { frequency: "220" }).result, /200/);
  assert.match(run("proj1c", "guitar-pluck", { draws: "0.0,0.9" }).result, /-0.5.*0.4/);
  assert.match(run("proj1c", "guitar-sample", { samples: "0.1,-0.3" }).result, /0.1/);
});

test("linked and array implementations expose their distinct empty and equality behavior", () => {
  assert.match(run("proj1c", "array-add-first", { items: "", value: "A" }).result, /nextFirst = 7/);
  assert.match(run("proj1c", "array-remove-first", { items: "" }).result, /size = -1/);
  assert.match(run("proj1c", "linked-remove-first", { items: "" }).result, /size = 0/);
  assert.equal(run("proj1c", "array-to-list", { items: "" }).result, "null");
  assert.equal(run("proj1c", "linked-to-list", { items: "" }).result, "[]");
  for (const kind of ["array", "linked"]) {
    assert.equal(run("proj1c", kind + "-get-recursive", { items: "a,b,c", index: "2" }).result, "c");
    assert.equal(run("proj1c", kind + "-get", { items: "a,b,c", index: "-1" }).result, "null");
    assert.equal(
      run("proj1c", kind + "-equals", { items: "a,b", other: "a,b", kind: "另一种队列" }).result,
      "false",
    );
    assert.equal(
      run("proj1c", kind + "-equals", { items: "a,b", other: "a,b", kind: "同类型" }).result,
      "true",
    );
    assert.deepEqual(run("proj1c", kind + "-iterate", { items: "a,b,c" }).cells, ["a", "b", "c"]);
  }
  assert.match(run("proj1c", "array-grow").result, /16/);
  assert.match(run("proj1c", "array-shrink", { before: "3" }).result, /容量 8/);
  assert.match(run("proj1c", "array-shrink", { before: "4" }).result, /容量 16/);
  assert.equal(run("proj1c", "max-default", { items: "red,sky,a" }).result, "red");
  assert.equal(run("proj1c", "max-override", { items: "zz,aaa", comparison: "字典序" }).result, "zz");
});

test("NGramMap reproduces the course’s count and text fixtures and copies the requested year range inclusively", () => {
  assert.deepEqual(
    run("proj2a", "count-history", { word: "request", startYear: "2006", endYear: "2007" }).bars,
    [
      { label: "2006", value: 677820 },
      { label: "2007", value: 697645 },
    ],
  );
  assert.deepEqual(run("proj2a", "count-history", { word: "missing" }).bars, []);
  assert.equal(
    run("proj2a", "history-text").result,
    "request: {2006=2.44740192927834E-5, 2007=2.464488338318067E-5}\nairport: {2007=6.2068176510855946E-6}\n",
  );
  const relative = run("proj2a", "summed-weight", {
    words: "fish,dog",
    startYear: "1865",
    endYear: "1865",
  });
  assert.ok(Math.abs(relative.bars[0].value - 212316 / 2563919231) < 1e-15);
  assert.deepEqual(
    run("proj2a", "series-copy", {
      series: "1399=1,1990=2,2000=3,2101=4",
      startYear: "2000",
      endYear: "2000",
    }).bars,
    [
      { label: "1990", value: 2 },
      { label: "2000", value: 3 },
    ],
  );
  assert.deepEqual(run("proj2a", "series-divide", { left: "1990=1,2000=6", right: "2000=3" }).bars, [
    { label: "2000", value: 2 },
  ]);
});

test("the WordNet sample keeps each sense of a word and intersects words rather than synset identifiers", () => {
  assert.deepEqual(run("proj2b", "hyponyms", { word: "animal", second: "machine" }).cells, ["crane"]);
  const one = run("proj2b", "hyponyms", { word: "crane", second: "" });
  assert.ok(one.cells.includes("lifting_crane"));
  assert.match(run("proj2b", "hyponyms", { word: "unlisted" }).result, /IllegalArgumentException/);
  assert.equal(run("proj2b", "wordnet-handler", { words: "" }).result, "[]");
});

test("2C distinguishes the checked-in ranking assertion from a handler that ignores k and years", () => {
  const example = item("proj2c", "rank-example");
  assert.equal(example.status, "course");
  assert.match(run("proj2c", "rank-example").result, /CS170, CS61A, CS61B, CS61C/);
  assert.equal(item("proj2c", "grader").status, "todo");
  const a = run("proj2c", "handler-parameters", {
    words: "bird",
    k: "1",
    startYear: "2001",
    endYear: "2002",
  });
  const b = run("proj2c", "handler-parameters", {
    words: "bird",
    k: "5",
    startYear: "2010",
    endYear: "2020",
  });
  assert.equal(a.result, b.result);
  assert.ok(a.cells.length > 1);
});

test("BSP uses the Java Random seed, the left-child origin and the minimum dimensions in the submission", () => {
  const split = run("proj3", "rectangle-split", { seed: "0", width: "95", height: "55" });
  assert.deepEqual(
    split.steps[0].geometry.rects.map(({ x, y, w, h }) => [x, y, w, h]),
    [
      [3, 3, 51, 55],
      [54, 3, 44, 55],
    ],
  );
  assert.deepEqual(
    run("proj3", "rectangle-split", { seed: "0", width: "11", height: "50" }).geometry.rects.map(
      ({ w, h }) => [w, h],
    ),
    [[11, 50]],
  );
  assert.match(
    run("proj3", "leaf-room", { seed: "0", width: "4", height: "4" }).result,
    /IllegalArgumentException/,
  );
  const rooms = run("proj3", "collect-rooms", { seed: "1324433", width: "32", height: "20" }).geometry
    .rects;
  assert.deepEqual(
    rooms.map(({ x, y, w, h }) => [x, y, w, h]),
    [
      [21, 6, 5, 15],
      [29, 8, 5, 13],
    ],
  );
  const raw = run("proj3", "leaf-room", { seed: "9223372036854775807", width: "10", height: "9" })
    .geometry.rects[0];
  assert.deepEqual([raw.x, raw.y, raw.w, raw.h], [6, 4, 5, 3]);
  assert.match(run("proj3", "world-seed", { input: "n123s" }).result, /12\b/);
  assert.equal(item("proj3", "connect-regions").status, "todo");
  assert.equal(item("proj3", "save-world").status, "todo");
  assert.equal(item("proj3", "load-world").status, "todo");
});

test("World local operations keep the swapped region indexes, water writes and non-wall pruning rule", () => {
  const fill = run("proj3", "fill-room", { row: "1", column: "3" });
  assert.match(fill.result, /FLOOR.*\(6, 4\)/);
  assert.match(fill.result, /region.*\(4, 6\)/);
  const maze = run("proj3", "maze-step", { targets: "空,墙,墙,墙" });
  assert.match(maze.result, /WATER.*\(6, 5\).*\(7, 5\)/);
  assert.match(run("proj3", "dead-ends", { neighbors: "墙,墙,墙,空" }).result, /WALL/);
  assert.match(run("proj3", "dead-ends", { neighbors: "墙,墙,空,空" }).result, /FLOOR/);
});

test("the private comparator retains Java signed overflow and tile classification compares the underlying glyph", () => {
  assert.equal(
    run("proj1c", "integer-comparator", { left: "2147483647", right: "-1" }).result,
    "-2147483648",
  );
  assert.equal(run("proj3", "tile-kind", { tile: "CELL", method: "isBoundaryTile" }).result, "true");
  assert.equal(run("proj3", "tile-kind", { tile: "WATER", method: "isGroundTile" }).result, "false");
});

test("invalid edits are marked for the form and never produce a source action", () => {
  const rejected = run("proj1c", "guitar-string", { frequency: "0" });
  assert.equal(rejected.invalid, true);
  assert.deepEqual(rejected.steps, []);
  assert.equal(
    run("proj2a", "series-divide").bars.every((p) => Number.isFinite(p.value)),
    true,
  );
});

test("all eight projects have unique addressable exercises and bounded source-linked defaults", () => {
  assert.deepEqual(Object.keys(projects), [
    "proj0",
    "proj1a",
    "proj1b",
    "proj1c",
    "proj2a",
    "proj2b",
    "proj2c",
    "proj3",
  ]);
  for (const [stage, entries] of Object.entries(projects)) {
    assert.equal(new Set(entries.map((q) => q.id)).size, entries.length, stage);
    for (const e of entries) {
      assert.ok(e.path.startsWith(stage + "/"), e.id);
      assert.ok(e.start >= 1 && e.end >= e.start, e.id);
      if (!e.run) continue;
      const out = run(stage, e.id);
      assert.equal(typeof out.result, "string", e.id);
      assert.ok(out.steps.length > 0 && out.steps.length <= 185, e.id);
      for (const s of out.steps) {
        assert.ok(
          s.label && s.lines[0] >= e.start && s.lines[1] <= e.end && s.lines[1] >= s.lines[0],
          stage + "/" + e.id + " " + JSON.stringify(s.lines),
        );
        assert.ok(
          (s.active || []).every((i) => i >= 0 && i < s.cells.length),
          stage + "/" + e.id,
        );
      }
    }
  }
});
