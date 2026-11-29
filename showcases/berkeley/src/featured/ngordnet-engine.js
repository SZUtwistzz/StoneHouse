const workerUrl = "/projects/course-assets/ngordnet/worker.js";
const pending = new Map();
let worker;
let nextId = 0;

function getWorker() {
  if (worker) return worker;
  const current = new Worker(workerUrl, { type: "module", name: "NGordnet Java" });
  current.addEventListener("message", ({ data: { id, result, error } }) => {
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    if (error) request.reject(new Error(error));
    else request.resolve(result);
  });
  function failed(event) {
    if (worker !== current) return;
    for (const request of pending.values()) {
      request.reject(new Error(event.message || "Could not start the NGordnet worker"));
    }
    pending.clear();
    current.terminate();
    worker = undefined;
  }
  current.addEventListener("error", failed);
  current.addEventListener("messageerror", failed);
  worker = current;
  return worker;
}

function request(method, args) {
  return new Promise((resolve, reject) => {
    const current = getWorker();
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    try {
      current.postMessage({ id, method, args });
    } catch (error) {
      pending.delete(id);
      reject(error);
    }
  });
}

export async function queryHistory(words, startYear, endYear) {
  return request("queryHistory", [words, startYear, endYear]);
}

export async function lookupSenses(word) {
  return request("lookupSenses", [word]);
}

export async function getChildren(id) {
  return request("getChildren", [id]);
}
