import { childIds, history, senseIds } from "./course-runtime.js";

const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

function bucket(word, count) {
  let hash = 0;
  for (const byte of encoder.encode(word)) hash = (hash * 31 + byte) % count;
  return hash;
}

function readVarint(bytes, cursor) {
  let result = 0;
  let place = 1;
  while (cursor.at < bytes.length && place <= Number.MAX_SAFE_INTEGER) {
    const byte = bytes[cursor.at++];
    result += (byte & 127) * place;
    if (byte < 128) return result;
    place *= 128;
  }
  throw new Error("Invalid NGordnet history shard");
}

function sliceField(bytes, cursor) {
  const length = readVarint(bytes, cursor);
  const start = cursor.at;
  cursor.at += length;
  if (cursor.at > bytes.length) throw new Error("Incomplete NGordnet history shard");
  return bytes.subarray(start, cursor.at);
}

function historyIndex(bytes) {
  const cursor = { at: 0 };
  const words = new Map();
  while (cursor.at < bytes.length) {
    const word = decoder.decode(sliceField(bytes, cursor));
    words.set(word, sliceField(bytes, cursor));
  }
  return words;
}

// Restore the original three TSV columns consumed by NGramMap's constructor.
function wordRows(word, bytes) {
  if (!bytes) return "";
  const rows = [];
  const cursor = { at: 0 };
  let year = 0;
  let count = 0;
  while (cursor.at < bytes.length) {
    year += readVarint(bytes, cursor);
    const delta = readVarint(bytes, cursor);
    count += delta % 2 === 0 ? delta / 2 : -(delta + 1) / 2;
    rows.push(word + "\t" + year + "\t" + count);
  }
  return rows.join("\n");
}

async function assetBytes(response) {
  const bytes = new Uint8Array(await response.arrayBuffer());
  // Static hosts may serve .gz verbatim or have already applied Content-Encoding.
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const json = (bytes) => JSON.parse(decoder.decode(bytes));
const text = (bytes) => decoder.decode(bytes);
const describe = (id, row) => ({
  id, words: row[0].split(" "), gloss: row[1], hasChildren: row[2].length > 0,
});

export function openCorpus(fetchAsset = fetch) {
  const ready = new Map();
  const loading = new Map();
  async function read(path, parse) {
    if (ready.has(path)) {
      const value = ready.get(path);
      ready.delete(path);
      ready.set(path, value);
      return value;
    }
    if (loading.has(path)) return loading.get(path);
    const promise = (async () => {
      const response = await fetchAsset(new URL(path, import.meta.url));
      if (!response.ok) throw new Error("Could not load NGordnet data (" + response.status + ")");
      const value = parse(await assetBytes(response));
      ready.set(path, value);
      if (ready.size > 48) ready.delete(ready.keys().next().value);
      return value;
    })();
    loading.set(path, promise);
    try {
      return await promise;
    } finally {
      loading.delete(path);
    }
  }

  const dataset = () => read("dataset.json", json);
  const nodePage = (page) => read("nodes/" + page + ".gz", json);
  async function queryHistory(words, startYear, endYear) {
    if (!Array.isArray(words) || words.some((word) => typeof word !== "string")) {
      throw new TypeError("Expected an array of words");
    }
    if (!Number.isInteger(startYear) || !Number.isInteger(endYear) ||
        startYear < 1400 || endYear > 2100 || endYear < startYear) {
      throw new RangeError("Expected a year range between 1400 and 2100");
    }
    if (!words.length) return [];
    const [info, totals] = await Promise.all([dataset(), read("totals.csv", text)]);
    return Promise.all(words.map(async (input) => {
      const word = input.trim();
      const page = bucket(word, info.historyBuckets);
      const index = await read("history/" + page + ".gz", historyIndex);
      return history(word, startYear, endYear, wordRows(word, index.get(word)), totals);
    }));
  }

  async function lookupSenses(input) {
    const word = input.trim().replace(/\s+/gu, "_");
    if (!word) return [];
    const info = await dataset();
    const routes = await read("terms/" + bucket(word, info.termBuckets) + ".gz", json);
    if (!Object.hasOwn(routes, word)) return [];
    const pages = new Map(await Promise.all(routes[word].map(async (page) => [page, await nodePage(page)])));
    const lines = [];
    for (const [page, rows] of pages) {
      rows.forEach(([words], index) => lines.push((page * info.pageSize + index) + "," + words));
    }
    return Array.from(senseIds(word, lines.join("\n")), (id) =>
      describe(id, pages.get(Math.floor(id / info.pageSize))[id % info.pageSize])
    ).sort((a, b) => a.words.indexOf(word) - b.words.indexOf(word) || a.id - b.id);
  }

  async function getChildren(id) {
    if (!Number.isSafeInteger(id) || id < 0) return [];
    const info = await dataset();
    if (id >= info.synsets) return [];
    const row = async (node) => (await nodePage(Math.floor(node / info.pageSize)))[node % info.pageSize];
    const parent = await row(id);
    const children = childIds(id, [id, ...parent[2]].join(","));
    const nodes = await Promise.all(Array.from(children, async (node) => describe(node, await row(node))));
    return nodes.sort((a, b) => a.words[0].localeCompare(b.words[0], "en") || a.id - b.id);
  }

  return { queryHistory, lookupSenses, getChildren };
}

if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  const corpus = openCorpus();
  self.addEventListener("message", async ({ data: { id, method, args } }) => {
    try {
      if (!Object.hasOwn(corpus, method)) throw new Error("Unknown NGordnet query");
      self.postMessage({ id, result: await corpus[method](...args) });
    } catch (error) {
      self.postMessage({ id, error: error.message || String(error) });
    }
  });
}
