import opening from "../../runtime/ants/opening.json" with { type: "json" };

export const openingAntsState = opening;

export function createAntsEngine() {
  let worker = null;
  let connection = null;
  let disposed = false;
  let requestId = 0;
  const pending = new Map();

  function close(error) {
    worker?.terminate();
    worker = null;
    connection = null;
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  }

  async function connect() {
    const active = new Worker(new URL("./ants-worker.js", import.meta.url), { name: "cs61a-ants" });
    worker = active;
    active.onmessage = ({ data }) => {
      if (active !== worker) return;
      if (data.fatal) {
        close(new Error(data.fatal));
        return;
      }
      const request = pending.get(data.id);
      if (!request) return;
      pending.delete(data.id);
      if (data.error) request.reject(new Error(data.error));
      else request.resolve(data.state);
    };
    active.onerror = active.onmessageerror = () => {
      if (worker === active) close(new Error("游戏引擎加载失败，请重新开局。"));
    };
    const { sources } = await import("../../runtime/ants/worker-sources.js");
    if (worker !== active) throw new Error("游戏连接已关闭。");
    active.postMessage({ sources });
    return active;
  }

  async function request(command, ...args) {
    if (disposed) throw new Error("游戏连接已关闭。");
    const connecting = connection ??= connect();
    let active;
    try {
      active = await connecting;
    } catch (error) {
      if (connection === connecting) close(error);
      throw error;
    }
    if (active !== worker) throw new Error("游戏连接已关闭。");
    const id = ++requestId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        active.postMessage({ id, command, args });
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  }

  return {
    reset: (mode = "opening") => request("reset", mode),
    deploy: (lane, col, type) => request("deploy", lane, col, type),
    remove: (lane, col) => request("remove", lane, col),
    step: () => request("step"),
    round: () => request("round"),
    dispose() {
      disposed = true;
      close(new Error("游戏连接已关闭。"));
    },
  };
}
