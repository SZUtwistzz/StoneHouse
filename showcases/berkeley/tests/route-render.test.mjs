import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";
import { createServer } from "vite";
import python from "../src/content/python.js";
import coursework from "../src/content/java-coursework.js";
import projects from "../src/content/java-projects.js";
import { locationFor } from "../src/catalog.js";
import { sourceQuestion } from "../src/source-question.js";

test("every course exercise has a working direct entry, source panel and complete assignment list", async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, logLevel: "error" });
  let count = 0;
  try {
    const { App } = await server.ssrLoadModule("/src/App.jsx");
    for (const [key, catalog] of Object.entries({
      cs61a: python,
      cs61b: { ...coursework, ...projects },
    })) {
      for (const [assignment, items] of Object.entries(catalog))
        for (const q of items) {
          globalThis.window = {
            location: { href: "https://stonehousedesk.cn" + locationFor(key, assignment, q.id) },
          };
          const page = renderToString(React.createElement(App, { catalog }));
          assert.ok(
            page.includes('aria-label="对应源码"') && page.includes('id="question-list"'),
            assignment + "/" + q.id,
          );
          assert.match(page, /aria-current="true"/);
          if (q.id === "minimum-mewtations")
            assert.ok(page.includes("substitute") && !page.includes("正在载入源码"));
          if (q.id === "guitar-string")
            assert.ok(page.includes("buffer.removeFirst") && !page.includes("正在载入源码"));
          count++;
        }
    }
    console.log(count + " public question routes");
  } finally {
    delete globalThis.window;
    await server.close();
  }
});
test("the source exercise for unfinished work uses the pinned file's actual content", () => {
  const empty = sourceQuestion("", 1, 1);
  assert.equal(empty.answer, "0 行");
  const stub = sourceQuestion(
    "class Tree {\n    Object get() {\n        return null;\n    }\n}\n",
    1,
    5,
  );
  assert.equal(stub.answer, "L3");
  assert.ok(stub.options.includes("L3"));
  assert.equal(stub.excerpt, "return null;");
});
