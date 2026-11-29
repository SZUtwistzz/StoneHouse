const directory = new URL("/projects/course-assets/ants-runtime/pyodide-0.27.8/", self.location.href);
let initialized;

async function boot(sources) {
  importScripts(new URL("pyodide.js", directory).href);
  const python = await self.loadPyodide({ indexURL: directory.href, fullStdLib: false, stdout() {} });
  python.FS.mkdirTree("/course");
  for (const [name, source] of Object.entries(sources)) python.FS.writeFile("/course/" + name, source);
  return python.runPython("import sys\nsys.path.insert(0, '/course')\nfrom match import make_dispatch\nmake_dispatch()");
}

self.onmessage = ({ data }) => {
  if (data.sources) {
    initialized = boot(data.sources);
    initialized.catch(() => self.postMessage({ fatal: "Python 引擎加载失败，请重新开局。" }));
    return;
  }
  // Promise callbacks retain message order. Each Python command completes synchronously in this worker.
  initialized.then((dispatch) => {
    try {
      const state = JSON.parse(dispatch(JSON.stringify({ command: data.command, args: data.args })));
      self.postMessage({ id: data.id, state });
    } catch {
      self.postMessage({ id: data.id, error: "这次游戏操作未完成，请重新开局。" });
    }
  }, () => {});
};
