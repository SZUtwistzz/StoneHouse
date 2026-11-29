(function(){"use strict";const r=new URL("/projects/course-assets/ants-runtime/pyodide-0.27.8/",self.location.href);let t;async function i(e){importScripts(new URL("pyodide.js",r).href);const s=await self.loadPyodide({indexURL:r.href,fullStdLib:!1,stdout(){}});s.FS.mkdirTree("/course");for(const[o,n]of Object.entries(e))s.FS.writeFile("/course/"+o,n);return s.runPython(`import sys
sys.path.insert(0, '/course')
from match import make_dispatch
make_dispatch()`)}self.onmessage=({data:e})=>{if(e.sources){t=i(e.sources),t.catch(()=>self.postMessage({fatal:"Python 引擎加载失败，请重新开局。"}));return}t.then(s=>{try{const o=JSON.parse(s(JSON.stringify({command:e.command,args:e.args})));self.postMessage({id:e.id,state:o})}catch{self.postMessage({id:e.id,error:"这次游戏操作未完成，请重新开局。"})}},()=>{})}})();
