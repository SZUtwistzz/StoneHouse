import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

const at = (path) => new URL(path, import.meta.url);

test("the first board is available before creating or downloading a Python worker", async () => {
  const { createAntsEngine, openingAntsState } = await import("../src/featured/ants-engine.js");
  assert.equal(openingAntsState.board[1][2].ant.type, "Thrower");
  assert.equal(openingAntsState.board[1][2].bees[0].health, 3);
  const idle = createAntsEngine();
  idle.dispose();
  await assert.rejects(idle.reset());
});

test("the vendored WASM distribution exists locally and matches the course source shown to visitors", async () => {
  const prefix = "../public/projects/course-assets/ants-runtime/pyodide-0.27.8/";
  const lock = JSON.parse(await readFile(at(prefix + "pyodide-lock.json"), "utf8"));
  assert.equal(lock.info.python, "3.12.7");
  assert.equal(lock.info.version, "0.27.8");
  const wasm = await readFile(at(prefix + "pyodide.asm.wasm"));
  assert.deepEqual([...wasm.subarray(0, 4)], [0, 97, 115, 109]);
  for (const name of ["pyodide.js", "pyodide.asm.js", "python_stdlib.zip", "Pyodide-LICENSE.txt"]) {
    assert.ok((await readFile(at(prefix + name))).length > 100, name);
  }
  const displayed = JSON.parse(await readFile(at("../public/projects/course-assets/source/cs61a.json"), "utf8"));
  assert.equal(await readFile(at("../runtime/ants/course/ants.py"), "utf8"), displayed["project/ants/ants.py"]);
});

test("the CPython match shows original damage, valid placement boundaries and terminal rules", () => {
  const result = spawnSync("python3", ["-B", fileURLToPath(at("ants-runtime.py"))], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("the pinned WebAssembly CPython plays the byte-for-byte same prepared position", async () => {
  const dir = at("../public/projects/course-assets/ants-runtime/pyodide-0.27.8/");
  const { loadPyodide } = createRequire(import.meta.url)(fileURLToPath(new URL("pyodide.js", dir)));
  const python = await loadPyodide({ indexURL: fileURLToPath(dir), stdout() {} });
  python.FS.mkdirTree("/course");
  for (const file of ["course/ants.py", "course/ants_plans.py", "course/ucb.py", "match.py"]) {
    python.FS.writeFile("/course/" + file.split("/").at(-1), await readFile(at("../runtime/ants/" + file)));
  }
  const dispatch = python.runPython("import sys\nsys.path.insert(0, '/course')\nfrom match import make_dispatch\nmake_dispatch()");
  try {
    const send = (command, ...args) => JSON.parse(dispatch(JSON.stringify({ command, args })));
    const fixture = JSON.parse(await readFile(at("../runtime/ants/opening.json"), "utf8"));
    assert.deepEqual(send("reset", "opening"), fixture);
    const deployed = send("deploy", 1, 2, "Bodyguard");
    assert.equal(deployed.board[1][2].contained.type, "Thrower");
    const shot = send("step");
    assert.deepEqual([shot.trace.line, shot.trace.via.line, shot.board[1][2].bees[0].health], [204, 364, 2]);
    const sting = send("round").find((state) => state.trace.kind === "sting");
    assert.deepEqual([sting.trace.line, sting.board[1][2].ant.health, sting.board[1][2].contained.health], [567, 1, 1]);
    assert.equal(send("reset", "fresh").food, 2);
    assert.deepEqual(send("reset", "opening"), fixture);
    send("deploy", 1, 2, "Tank");
    const splash = send("step");
    const tankShot = send("step");
    assert.deepEqual([splash.trace.line, splash.board[1][2].bees[0].health], [393, 2]);
    assert.deepEqual([tankShot.trace.line, tankShot.trace.via.line, tankShot.board[1][2].bees[0].health], [204, 395, 1]);
  } finally {
    dispatch.destroy();
  }
});
