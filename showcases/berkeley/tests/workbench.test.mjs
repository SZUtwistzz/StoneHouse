import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { courses, githubLink, locationFor, readLocation, statusNames } from "../src/catalog.js";
import { stringSignal } from "../src/guitar-audio.js";
import python from "../src/content/python.js";
import labs from "../src/content/java-coursework.js";
import projects from "../src/content/java-projects.js";

test("direct course, assignment, question, and fallback URLs", () => {
  const url = (path) => new URL(path, "https://stonehousedesk.cn");
  assert.deepEqual(readLocation(url("/projects/cs61a/")), {
    key: "cs61a",
    assignment: "ants",
    requested: null,
  });
  assert.deepEqual(readLocation(url("/projects/cs61b/")), {
    key: "cs61b",
    assignment: "proj2a",
    requested: null,
  });
  assert.deepEqual(readLocation(url(locationFor("cs61a", "hw03", "num-eights"))), {
    key: "cs61a",
    assignment: "hw03",
    requested: "num-eights",
  });
  assert.equal(readLocation(url("/projects/cs61b/?assignment=absent")).assignment, "proj2a");
  for (const q of python.cats)
    assert.equal(readLocation(url("/projects/cs61a/?question=" + q.id)).assignment, "cats", q.id);
  for (const q of projects.proj1c)
    assert.equal(readLocation(url("/projects/cs61b/?question=" + q.id)).assignment, "proj1c", q.id);
  assert.match(
    githubLink(courses.cs61a, "project/cats/cats.py", 266, 268),
    /2706c3273f88314a03fb33b9c3739d3c2b5e8b80\/project\/cats\/cats.py#L266-L268$/,
  );
});
test("pluck synthesis uses the same deque samples and Java decay as the walkthrough", () => {
  const pcm = stringSignal(11025, [0.4, 0.2, -0.1, 0.2], 0.002, () => 0.5);
  for (const [index, n] of [
    [0, 0.4],
    [1, 0.2],
    [2, -0.1],
    [4, 0.2988],
    [5, 0.0498],
  ])
    assert.ok(Math.abs(pcm[index] - n) < 0.000001);
  assert.throws(() => stringSignal(0, []), RangeError);
});
for (const [key, entries] of Object.entries({ cs61a: python, cs61b: { ...labs, ...projects } })) {
  test(key + " catalog, source links, default and alternate action lines", async () => {
    const course = courses[key];
    assert.deepEqual(new Set(Object.keys(entries)), new Set(course.items.map(([id]) => id)));
    const json = JSON.parse(
      await readFile(
        new URL("../public/projects/course-assets/source/" + key + ".json", import.meta.url),
        "utf8",
      ),
    );
    let count = 0,
      runnable = 0;
    for (const [assignment, questions] of Object.entries(entries)) {
      const ids = new Set();
      assert.ok(questions.length > 0, assignment);
      for (const q of questions) {
        assert.ok(q.id && !ids.has(q.id), assignment + "/" + q.id);
        ids.add(q.id);
        count++;
        const label = assignment + "/" + q.id;
        assert.ok(q.title && q.summary && statusNames[q.status], label);
        const valueFor = (path, revision) =>
          json[revision && revision !== course.revision ? revision + "@" + path : path];
        function checkRange(path, revision, start, end) {
          const raw = valueFor(path, revision);
          assert.equal(typeof raw, "string", label + " " + path);
          if (!raw.length) return;
          const length = raw.trimEnd().split(/\r?\n/).length;
          assert.ok(
            start > 0 && end >= start && end <= raw.split(/\r?\n/).length,
            label + " " + path + " " + start + ".." + end + " / " + length,
          );
        }
        checkRange(q.path, q.revision, q.start, q.end);
        for (const related of [].concat(q.related || [])) {
          if (related.path) checkRange(related.path, related.revision, related.start, related.end);
          if (related.assignment)
            assert.ok(
              entries[related.assignment]?.some((item) => item.id === related.exercise),
              label + " related",
            );
        }
        if (!q.run) continue;
        runnable++;
        const result = q.run(Object.fromEntries(q.fields.map((f) => [f.key, String(f.value ?? "")])));
        assert.equal(typeof result.result, "string", label);
        assert.ok(result.steps?.length, label + " lacks default trace");
        for (const s of result.steps) {
          assert.ok(s.label, label);
          checkRange(s.path || q.path, s.revision || q.revision, s.lines[0], s.lines[1] ?? s.lines[0]);
        }
      }
    }
    assert.ok(runnable >= course.items.length);
    console.log(
      course.code +
        " · " +
        course.items.length +
        " assignments · " +
        count +
        " questions · " +
        runnable +
        " executable",
    );
  });
}
