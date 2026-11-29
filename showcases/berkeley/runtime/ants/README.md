# Ants 的 Python 运行时

`course/` 保存 `SZUtwistzz/UCB_cs61a` 的提交 `2706c3273f88314a03fb33b9c3739d3c2b5e8b80` 中的三份原文件。游戏使用原版 `GameState.simulate()`、`deploy_ant()`、`remove_ant()` 和完整的简单难度突袭计划。蚁种、费用、伤害与胜负均由这些对象决定。[课程源码](https://github.com/SZUtwistzz/UCB_cs61a/tree/2706c3273f88314a03fb33b9c3739d3c2b5e8b80/project/ants)

准备局有三条六格通道。第零个时间点多放出一只普通蜜蜂，固定随机种子为 `0`。采集蚁先生产三个回合，随后在中路蜜蜂抵达的格子部署投掷蚁。展示的第 4 回合和初始食物均来自真实对局。完整新局使用三条九格水陆通道、两份食物和原课程的十一只来袭蜂，每次重新生成蜂群的入口选择。

`match.py` 在 CPython 的跟踪回调中读取昆虫行动后的状态。每次推进仅演算到原生成器的下一个部署机会或终局。单步操作逐次交付同一回合的行动画面，回合操作交付余下画面。页面收到新部署机会后才可改动棋盘。源码行号对应 `course/ants.py`，SHA-256 校验与源码展示共同锁定这份文件。

首次绘制直接读取 `opening.json`。启动游戏才加载本域的 Web Worker、Python 源码与 Pyodide 0.27.8（CPython 3.12.7）。每个页面实例独占一个 worker，关闭后终止。分发文件和许可位于 [本地运行时目录](../../public/projects/course-assets/ants-runtime/pyodide-0.27.8/)。[Pyodide 0.27.8 源码](https://github.com/pyodide/pyodide/tree/0.27.8)

从仓库根目录检查固定版本、首局快照、原生 CPython 和实际 WebAssembly 分发包。

```sh
python3 -B showcases/berkeley/runtime/ants/prepare.py --check
node --test showcases/berkeley/tests/ants-runtime.test.mjs
```

修改适配器后运行 `python3 -B showcases/berkeley/runtime/ants/prepare.py` 重新生成首局。需要恢复分发包时，添加 `--fetch-runtime`。脚本校验 npm 归档的 SHA-512 和每份运行时文件、许可与课程源码的 SHA-256。日常构建和回归使用仓库中的本地文件。
