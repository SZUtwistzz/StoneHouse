# Berkeley 课程作品集

这两个独立静态页面发布在 Stone House 的 `/projects/cs61a/` 和 `/projects/cs61b/`。每份作业的题单、可修改的样例、逐步演算与固定版本的源码位置位于 `src/content/`。课程骨架、测试推演与作者实现分别标明状态。

CS61A 首页用同源 Web Worker 运行原版 Python Ants，可以接手中局或从空棋盘开始。[Python 运行时与开局](runtime/ants/README.md)

CS61B 首页在 NGordnet 的课程表单中运行编译自 Java 的查询代码。词频与 WordNet 数据按访问的词和节点加载，2B 的作业入口可以直接打开词义图。[Java 运行时与词库重建](runtime/ngordnet/README.md)

在本目录运行 `npm ci` 和 `npm test`。用 `npm run dev` 在浏览器中调试，或用 `npm run publish:static` 构建并更新前端公开目录中的两份作品。正式发布沿用 Stone House 的 main 分支发布流程。

`public/projects/course-assets/source/` 保存两份公开仓库的固定版本源码，普通构建可离线读取。变更来源版本时先更新 `src/catalog.js`，再运行 `node scripts/capture-sources.mjs` 重新生成源码文件与首屏片段。也可传入一个含 `cs61a/` 和 `cs61b/` 两份对应提交检出的父目录。

Python 对照验算支持 `CS61A_SOURCE_ROOT` 指向该版本的 CS61A 本地检出。代码行核验、Java 示例回归及两门课的默认样例检查随 `npm test` 运行。
