import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { history } from "../public/projects/course-assets/ngordnet/course-runtime.js";
import { openCorpus } from "../public/projects/course-assets/ngordnet/worker.js";

const readAsset = async (url) => new Response(await readFile(url));

test("the full course corpus produces the Java counts, weights and HISTORY (TEXT)", async () => {
  const { queryHistory } = openCorpus(readAsset);
  const [hardware, software, quizzical] = await queryHistory(["hardware", "software", "quizzical"], 1977, 1977);
  assert.deepEqual(hardware, {
    word: "hardware", known: true, text: "hardware: {1977=1.4244386221055754E-5}",
    points: [{ year: 1977, count: 249759, perMillion: 249759 / 17533854820 * 1_000_000 }],
  });
  assert.deepEqual(software, {
    word: "software", known: true, text: "software: {1977=1.4526754248556052E-5}",
    points: [{ year: 1977, count: 254710, perMillion: 254710 / 17533854820 * 1_000_000 }],
  });
  assert.ok(quizzical.known);
  const [request] = await queryHistory(["request"], 2006, 2007);
  assert.deepEqual(request.points.map((p) => p.count), [2055951, 1967715]);
  const spellings = await queryHistory(["eBook", "ebook", "iPhone"], 2019, 2019);
  assert.deepEqual(spellings.map((s) => s.points[0].count), [53486, 88769, 71788]);
});

test("unknown words, out-of-range observations, sparse records and real zeroes stay distinct", async () => {
  const { queryHistory } = openCorpus(readAsset);
  const [known, absent, mixedCase] = await queryHistory([" hardware ", "nonexistent-ngram", "Hardware"], 1400, 1470);
  assert.deepEqual(known, { word: "hardware", known: true, points: [], text: "hardware: {}" });
  assert.deepEqual(absent, { word: "nonexistent-ngram", known: false, points: [], text: "nonexistent-ngram: {}" });
  assert.equal(mixedCase.known, false);
  const [sparse] = await queryHistory(["hardware"], 1470, 1478);
  assert.deepEqual(sparse.points.map((p) => [p.year, p.count]), [[1476, 5]]);
  const withZero = history("word", 1900, 1902, "word\t1900\t0\nword\t1902\t8", "1900,75\n1901,99\n1902,100");
  assert.deepEqual(withZero.points, [
    { year: 1900, count: 0, perMillion: 0 }, { year: 1902, count: 8, perMillion: 80000 },
  ]);
  assert.equal(withZero.text, "word: {1900=0.0, 1902=0.08}");
  await assert.rejects(queryHistory(["word"], 1902, 1900), RangeError);
  await assert.rejects(queryHistory(["word"], 1400, 2101), RangeError);
});

test("WordNetReader keeps senses distinct and Graph returns only immediate outgoing edges", async () => {
  const { lookupSenses, getChildren } = openCorpus(readAsset);
  const [machine, human] = await lookupSenses("computer");
  assert.equal(machine.id, 31100);
  assert.equal(machine.gloss, "a machine for performing calculations automatically");
  assert.ok(machine.words.includes("computing_device"));
  assert.equal(human.id, 26937);
  assert.ok(human.words.includes("calculator"));
  assert.deepEqual((await lookupSenses("computer hardware")).map((s) => s.id), [45165]);
  assert.deepEqual((await lookupSenses("Turing_machine")).map((s) => s.id), [17257]);
  assert.deepEqual(await lookupSenses("turing_machine"), []);
  assert.deepEqual(await lookupSenses("__proto__"), []);

  const children = await getChildren(machine.id);
  assert.deepEqual(children.map((node) => node.id).sort((a, b) => a - b),
    [17257, 20519, 35196, 46322, 56824, 57197, 59213, 62587, 69279, 80550]);
  const digital = children.find((node) => node.words[0] === "digital_computer");
  assert.ok(digital.hasChildren);
  assert.ok((await getChildren(digital.id)).some((node) => node.words.includes("personal_computer")));
  const leaf = children.find((node) => node.words[0] === "server");
  assert.equal(leaf.hasChildren, false);
  assert.deepEqual(await getChildren(leaf.id), []);
});

test("parallel queries share lazy shard reads and a failed fetch can be retried", async () => {
  const paths = [];
  let failOnce = true;
  const corpus = openCorpus(async (url) => {
    const path = url.pathname.slice(url.pathname.lastIndexOf("/ngordnet/") + "/ngordnet/".length);
    paths.push(path);
    if (path.startsWith("history/") && failOnce) {
      failOnce = false;
      return new Response(null, { status: 503 });
    }
    return readAsset(url);
  });
  await assert.rejects(corpus.queryHistory(["hardware"], 1950, 2000), /503/);
  const [a, b] = await Promise.all([
    corpus.queryHistory(["hardware"], 1950, 2000),
    corpus.queryHistory(["hardware"], 1977, 1977),
  ]);
  assert.equal(a[0].points.length, 51);
  assert.deepEqual(a[0].points.find((p) => p.year === 1977), b[0].points[0]);
  assert.equal(paths.filter((p) => p.startsWith("history/")).length, 2);
  assert.equal(paths.filter((p) => p === "totals.csv").length, 1);
  assert.ok(paths.every((p) => !p.startsWith("nodes/") && !p.startsWith("terms/")));
  await corpus.lookupSenses("computer");
  assert.equal(paths.filter((p) => p.startsWith("nodes/")).length, 2);
  assert.equal(paths.filter((p) => p.startsWith("terms/")).length, 1);
});
