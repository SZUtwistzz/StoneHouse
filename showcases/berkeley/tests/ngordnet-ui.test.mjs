import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { createServer } from "vite";
import { courses } from "../src/catalog.js";
import { openCorpus } from "../public/projects/course-assets/ngordnet/worker.js";

test("the opening NGordnet chart is present before effects and preserves the original controls", async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, logLevel: "error" });
  try {
    const { default: Ngordnet, readQuery } = await server.ssrLoadModule("/src/featured/Ngordnet.jsx");
    const { openingHistory } = await server.ssrLoadModule("/src/featured/ngordnet-opening.jsx");
    const { cursorFor, seriesPath } = await server.ssrLoadModule("/src/featured/ngordnet-chart.jsx");
    const { default: QueryTrace, historySteps, graphSteps } = await server.ssrLoadModule("/src/featured/ngordnet-trace.jsx");
    const props = { course: courses.cs61b, courseKey: "cs61b" };
    const html = renderToString(React.createElement(Ngordnet, props));
    assert.deepEqual(openingHistory.map((s) => s.points.length), [51, 51]);
    const corpus = openCorpus(async (url) => new Response(await readFile(url)));
    const verified = await corpus.queryHistory(["hardware", "software"], 1950, 2000);
    assert.deepEqual(openingHistory, verified.map(({ text, ...series }) => series));
    assert.match(html, /aria-valuenow="1977"/);
    assert.match(html, /249,759/);
    assert.match(html, /254,710/);
    assert.match(html, /14\.24/);
    assert.match(html, /14\.53/);
    assert.match(html, /NGramMap.java#L67-L70/);
    assert.ok(html.indexOf('id="plot"') < html.indexOf('id="words"'));
    for (const id of ["words", "start", "end", "history", "historytext"]) assert.match(html, new RegExp('id="' + id + '"'));
    assert.match(html, /ngordnet_2a.html#L14-L45/);
    assert.match(html, /aria-expanded="false"/);
    const graphFirst = renderToString(React.createElement(Ngordnet, { ...props, initialGraph: true }));
    assert.match(graphFirst, /aria-expanded="true"/);
    assert.ok(graphFirst.indexOf('id="ng-graph-panel"') < graphFirst.indexOf('id="plot"'));
    assert.ok(html.indexOf('id="plot"') < html.indexOf('id="ng-graph-panel"'));
    assert.doesNotMatch(html, /ng-trace-detail/);
    assert.deepEqual(readQuery({ words: "radio， TV,radio", start: "1997", end: "1997" }),
      { words: ["radio", "TV"], start: 1997, end: 1997 });
    assert.equal(readQuery({ words: "radio", start: "1950", end: "1949" }).field, "end");
    assert.equal(readQuery({ words: "radio", start: "13e2", end: "1977" }).field, "start");
    const sparse = [{ year: 1960, perMillion: 1 }, { year: 1963, perMillion: 2 }];
    assert.equal(seriesPath(sparse, (n) => n, (n) => n), "M1960.00,1.00 M1963.00,2.00");
    assert.equal(cursorFor([...openingHistory, { word: "new", points: sparse }], 1977, "new"), 1963);

    const args = { words: ["hardware", "software"], start: 1950, end: 2000, mode: "chart", series: openingHistory };
    const stages = historySteps(args, 1977);
    assert.ok(stages.every((s) => s.path === "proj2a/src/ngrams/NGramMap.java"));
    assert.deepEqual(stages[1].lines, [73, 76]);
    assert.match(stages[2].detail, /249,759/);
    assert.match(stages[2].detail, /14.24/);
    const unknown = historySteps({ ...args, series: [{ word: "not-in-course", known: false, points: [] }] }, 1977);
    const empty = historySteps({ ...args, series: [{ word: "hardware", known: true, points: [] }] }, 1977);
    assert.match(unknown[1].detail, /词频索引中没有/);
    assert.match(empty[2].detail, /没有|尚未写入/);
    const parent = { id: 45165, words: ["hardware", "computer_hardware"] };
    const selected = { id: 53866, words: ["memory", "computer_memory"] };
    const graph = graphSteps({ word: "hardware", senses: [parent], node: selected, parent, children: [] });
    assert.match(graph[1].detail, /#45165.*#53866/);
    assert.match(graph.at(-1).detail, /0 个/);
    const missingWord = { word: "missing-in-wordnet", senses: [], node: null };
    const [miss] = graphSteps(missingWord);
    assert.equal(miss.browserSource, "/projects/course-assets/ngordnet/worker.js");
    const missingView = renderToString(React.createElement(QueryTrace, {
      ...props, result: args, graphContext: missingWord, year: 1977, position: 0,
    }));
    assert.match(missingView, /worker\.js/);
    assert.doesNotMatch(missingView, /WordNetReader\.java|Graph\.java|Java 运行过程/);
    const textStages = historySteps({ ...args, mode: "text" }, 1977);
    assert.equal(textStages[0].path, "proj2a/src/main/HistoryTextHandler.java");
    assert.equal(textStages.at(-1).path, textStages[0].path);
    assert.deepEqual(textStages.at(-1).lines, [26, 34]);
    const source = JSON.parse(await readFile(new URL("../public/projects/course-assets/source/cs61b.json", import.meta.url)));
    for (const action of [...stages, ...unknown, ...empty, ...graph, ...textStages]) {
      const lines = source[action.path].split("\n");
      assert.ok(action.lines[0] > 0 && action.lines[1] <= lines.length);
      assert.ok(lines.slice(action.lines[0] - 1, action.lines[1]).join("").trim());
    }
  } finally {
    await server.close();
  }
});
