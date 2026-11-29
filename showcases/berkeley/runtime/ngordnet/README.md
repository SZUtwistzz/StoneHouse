# NGordnet 浏览器运行时

作品页在同源 Web Worker 中运行 TeaVM 从 Java 字节码编译的 ES 模块。Project 2A 的 `NGramMap` 和 `TimeSeries` 给出原始计数及每年相对权重，`HistoryTextHandler` 生成 HISTORY (TEXT) 的 Java 原文。图表的每百万词频等于该权重乘以一百万。[固定版本课程源码](https://github.com/SZUtwistzz/UCB_cs61b/tree/7a797bfd37d66d48a11e62ddf758784ff136193b)

Project 2B 的 `WordNetReader` 建立词义索引，`Graph.getNeighbors` 返回直接下位词。构建脚本在校验源文件后给读入器补充两个只读方法，分别取得查询词的 synset ID 和某个 ID 的相邻节点。浏览器适配器用内存中的课程格式文本实现 algs4 的逐行输入，用同一查询记录调用文本处理器。编译器及其 Java 类库版本锁定为 TeaVM 0.12.3。[TeaVM JavaScript 模块](https://teavm.org/docs/runtime/js-modules.html)

## 数据

官方 `ngordnetData2022.zip` 的 SHA-256 是 `c267fd13a5c7161539819ab5dac7c5bb743b997c82acc3bc55a8615963fca3d7`。生成器读取其中的 `top_49887_words.csv`、`total_counts.csv`、`synsets.txt` 和 `hyponyms.txt`。该词频文件实际有 49,888 个不同词和 15,517,030 条逐年观测，覆盖 1470 至 2019 年。WordNet 有 119,188 个词、82,192 个词义节点和 84,505 条不同的直接边。[课程数据说明](https://sp24.datastructur.es/projects/proj2a/) · [原始压缩包](https://drive.google.com/file/d/1xGTZqCo5maiZjA307OPocmKDOTYlJXnz/view) · [分发声明](../../public/projects/course-assets/ngordnet/NOTICE.txt)

词频按 UTF-8 词名分片，用可变长整数存储年差和计数差。缺失年份保留为空，原始整数逐年还原。词义索引将查询导向候选页，Java 在页内解析准确的词义 ID。点开一个节点才读取其直接下位词的说明。Worker 合并并行的重复请求，最近读取的 48 个分片保存在内存中。首次打开作品仅需当前查询涉及的静态文件。

## 本地重建

从 `showcases/berkeley` 运行以下命令。Java 构建需要 JDK 17 或 21、Maven 3.9，以及现有的课程源码快照。首次编译会从 Maven Central 获取锁定版本的依赖。数据生成只需要 Python 3 和官方 ZIP。

```sh
python3 runtime/ngordnet/build.py
python3 runtime/ngordnet/pack_data.py /path/to/ngordnetData2022.zip
node --test tests/ngordnet-runtime.test.mjs
```

生成物位于 `public/projects/course-assets/ngordnet/`，可直接发布为静态文件。正常的 `npm run build` 和访客查询都使用这些已提交的生成物。浏览器从 `src/featured/ngordnet-engine.js` 调用 `queryHistory`、`lookupSenses` 和 `getChildren`。词频匹配区分大小写，接受 1400–2100 的闭区间。WordNet 也接受用空格输入课程的下划线短语。
