import { check, exercise, field, integer, list, number, output, select, step } from "./common.js";
import { JavaRandom } from "./rooms.js";

const base = "proj3/src/core/",
  path = base + "World.java";
const ex = (c) => exercise({ path, ...c });
const dirNames = ["东", "南", "西", "北"],
  directions = [
    [1, 0],
    [0, -1],
    [-1, 0],
    [0, 1],
  ];
const names = { 空: "NOTHING", 墙: "WALL", 地: "FLOOR", 水: "WATER", 界外: "界外" };
function tileList(text, n, outside = false) {
  const vals = list(text, n);
  check(
    vals.length === n && vals.every((v) => Object.hasOwn(names, v) && (outside || v !== "界外")),
    `请按顺序填 ${n} 项，可用空、墙、地、水${outside ? "、界外" : ""}。`,
  );
  return vals;
}
const at = (x, y) => "(" + x + ", " + y + ")";

const stages = [
  ["初始化网格", 36, 43, "分配 101 × 61 的网格，将每个格设为 NOTHING。"],
  ["分割并收集房间", 46, 46, "调用 spiltWorld，分割根区，再从叶区收集房间。"],
  ["填房间地板", 47, 47, "调用 FillRoom 设置地板与区域编号。"],
  ["填外围墙", 48, 48, "调用 FillWall，把邻近的空格标为墙。"],
  ["开掘迷宫", 49, 49, "调用 FillMaze，在候选空格上扩展。"],
  ["连接区域", 50, 50, "调用 connectRegions，当前方法体为空。"],
  ["修剪死路", 51, 51, "调用 pruneDeadEnds，迭代检查内部格。"],
];
export const worldItems = [
  ex({
    id: "world-seed",
    title: "从输入串截取种子",
    path: base + "AutograderBuddy.java",
    start: 20,
    end: 26,
    status: "debug",
    summary:
      "提交代码取 substring(1, length−2) 后才调用 Long.parseLong。输入 n123s 会抽出 12，再把它交给 World。",
    fields: [field("input", "模拟输入串", "n123s")],
    action: "检查输入串",
    run(v) {
      const s = String(v.input),
        end = s.length - 2;
      if (end < 1)
        return output("StringIndexOutOfBoundsException", [
          step("结束下标小于起始下标 1。", 21, 21, [s]),
        ]);
      const slice = s.slice(1, end),
        rows = [step(`从下标 1 截到 ${end}，得到「${slice}」。`, 21, 21, [s, slice], [1])];
      if (
        !/^[+-]?\d+$/.test(slice) ||
        slice.length > 24 ||
        BigInt(slice) < -(1n << 63n) ||
        BigInt(slice) >= 1n << 63n
      ) {
        rows.push(step("这一片段无法转成 Java long。", 21, 21, [slice], [0]));
        return output("NumberFormatException", rows, [slice]);
      }
      const seed = String(BigInt(slice));
      rows.push(step(`将种子 ${seed} 传给 World 的构造函数。`, 23, 23, [seed], [0]));
      return output("读取的种子为 " + seed, rows, [seed]);
    },
  }),
  ex({
    id: "generation-order",
    title: "世界生成的调用顺序",
    status: "partial",
    summary: "依照 generate 的实际语句阅读各阶段。区域连接的方法体仍为空，源码没有完成可玩的世界入口。",
    start: 35,
    end: 56,
    fields: [
      select(
        "stage",
        "定位调用",
        stages.map((s) => s[0]),
      ),
    ],
    action: "展开至所选阶段",
    run(v) {
      const n = stages.findIndex((s) => s[0] === v.stage) + 1,
        rows = stages.slice(0, n).map(([_, a, b, text], i) =>
          step(
            text,
            a,
            b,
            stages.slice(0, i + 1).map((s) => s[0]),
            [i],
          ),
        );
      return output(stages[n - 1][3], rows);
    },
  }),
  ex({
    id: "fill-room",
    title: "房间地板与区域编号",
    status: "debug",
    start: 64,
    end: 75,
    summary:
      "在左下角 (3, 3)、宽 5 高 3 的房间查看一次循环写入。grid 用列加 x、行加 y，regionMap 的两项偏移恰好交换。",
    fields: [number("row", "房内行偏移 i", 1, 0, 2), number("column", "房内列偏移 j", 3, 0, 4)],
    action: "写入一个地块",
    run(v) {
      const i = integer(v.row),
        j = integer(v.column),
        floor = at(3 + j, 3 + i),
        region = at(3 + i, 3 + j);
      return output(
        `FLOOR 写入 ${floor} · region 1 写入 ${region}`,
        [
          step("这是第一个房间，nextRegion 从 0 加到 1。", 65, 67, ["区域 1"]),
          step("按 j、i 偏移写地板 " + floor + "。", 68, 70, [floor], [0]),
          step("区域编号按 i、j 偏移写到 " + region + "。", 71, 71, [floor, region], [1]),
        ],
        [floor, region],
      );
    },
  }),
  ex({
    id: "fill-wall",
    title: "为房间周围补墙",
    start: 77,
    end: 102,
    summary:
      "取一个房间地块的 3 × 3 邻域，对合法且原为 NOTHING 的位置补墙。界外、已有地板和水域会保留。",
    fields: [field("tiles", "邻域九格，按从上到下逐行输入", "空,空,界外,地,地,空,水,空,墙")],
    action: "处理九个邻格",
    run(v) {
      const a = tileList(v.tiles, 9, true),
        rows = [],
        columns = 3;
      // The Java loops visit dx first, then dy from -1 to +1. The display uses top-to-bottom rows.
      for (const i of [6, 3, 0, 7, 4, 1, 8, 5, 2]) {
        const old = a[i];
        if (old === "空") a[i] = "墙";
        rows.push(
          step(
            old === "空"
              ? "相邻格合法且为空，写入 WALL。"
              : old === "界外"
                ? "checkValid 返回 false，跳过界外位置。"
                : "已有 " + names[old] + "，保留该格。",
            91,
            old === "空" ? 94 : 93,
            a,
            [i],
            { columns },
          ),
        );
      }
      return output(a.join("、"), rows, a, { columns });
    },
  }),
  ex({
    id: "maze-step",
    title: "迷宫的一次扩展与回退",
    start: 115,
    end: 168,
    summary:
      "给出 (5, 5) 周围两格外的状态。GrowMaze 只检查两格外是否可挖，选定方向后把中间格和目标格都写成 WATER。",
    fields: [
      field("targets", "两格外的状态，按东、南、西、北", "空,墙,空,空"),
      select("last", "上一次方向", ["无", ...dirNames]),
      field("seed", "Java long 随机种子", "0"),
    ],
    action: "推进迷宫一步",
    run(v) {
      const targets = tileList(v.targets, 4, true),
        rand = new JavaRandom(v.seed),
        last = dirNames.indexOf(v.last),
        choices = [],
        rows = [];
      for (const [i, t] of targets.entries()) {
        if (t === "空") choices.push(i);
        rows.push(
          step(
            `向${dirNames[i]}两格是${t}，${t === "空" ? "加入候选方向" : "跳过"}。`,
            155,
            t === "界外" ? 163 : 161,
            targets.map((x, j) => dirNames[j] + " · " + x),
            [i],
          ),
        );
      }
      if (!choices.length) {
        rows.push(step("没有候选方向，弹出当前单元并清空 lastDir。", 147, 149, ["栈顶已弹出"]));
        return output("回退一格 · lastDir = null", rows);
      }
      const keep = last >= 0 && choices.includes(last) && rand.double() > 0.5;
      const choice = keep ? last : choices[rand.int(choices.length)],
        [dx, dy] = directions[choice],
        mid = at(5 + dx, 5 + dy),
        to = at(5 + 2 * dx, 5 + 2 * dy);
      rows.push(
        step(
          `${keep ? "沿用" : "抽中"}${dirNames[choice]}。`,
          135,
          keep ? 136 : 138,
          choices.map((i) => dirNames[i]),
          [choices.indexOf(choice)],
        ),
      );
      rows.push(step(`中间格 ${mid} 和目标 ${to} 写为 WATER。`, 142, 143, [mid, to], [0, 1]));
      rows.push(step(`将 ${to} 压栈，更新 lastDir。`, 145, 146, [to], [0]));
      return output(`WATER 写入 ${mid}、${to}`, rows, [mid, to]);
    },
  }),
  ex({
    id: "dead-ends",
    title: "修剪一个死路格",
    start: 170,
    end: 191,
    summary: "对内部的一格判断一次。源码将四周所有非 WALL 格都计为邻居，NOTHING 也会计数。",
    fields: [
      select("center", "中心格", ["地", "水", "墙", "空"]),
      field("neighbors", "四邻，按东、西、北、南", "墙,墙,墙,空"),
    ],
    action: "判断是否剪除",
    run(v) {
      const a = tileList(v.neighbors, 4),
        rows = [],
        start = v.center;
      if (!["地", "水"].includes(start))
        return output(names[start], [
          step("只处理 FLOOR 或 WATER，其他中心格原样保留。", 176, 176, [names[start]], [0]),
        ]);
      let neighbors = 0;
      for (const [i, t] of a.entries()) {
        if (t !== "墙") neighbors++;
        rows.push(
          step(`相邻格是 ${names[t]}，当前非墙邻居有 ${neighbors} 个。`, 178 + i, 178 + i, a, [i]),
        );
      }
      const prune = neighbors <= 1,
        result = prune ? "WALL" : names[start];
      rows.push(
        step(
          prune ? "邻居数至多为 1，改墙并要求继续扫描。" : "邻居至少有 2 个，保留当前格。",
          184,
          prune ? 186 : 184,
          [result],
          [0],
        ),
      );
      return output(result, rows, [result]);
    },
  }),
  ex({
    id: "connect-regions",
    title: "连接各个区域",
    status: "todo",
    start: 49,
    end: 56,
    summary: "generate 会调用 connectRegions。该方法体为空，尚无连接区域的操作。",
    related: {
      label: "设计文档中的走廊方案",
      path: "proj3/Project 3 Design Doc.md",
      start: 34,
      end: 44,
    },
  }),
  ex({
    id: "save-world",
    title: "保存世界",
    status: "todo",
    start: 195,
    end: 199,
    summary: "saveWorld 当前只打印“存档功能没完成”。仓库没有写入文件的逻辑。",
  }),
  ex({
    id: "load-world",
    title: "载入世界",
    status: "todo",
    start: 201,
    end: 204,
    summary: "loadWorld 当前只打印“加载存档功能没完成”。仓库没有还原世界状态的逻辑。",
  }),
  ex({
    id: "world-main",
    title: "键盘交互入口",
    status: "todo",
    path: base + "Main.java",
    start: 3,
    end: 9,
    summary: "Main.main 只保留了课程注释。仓库中的种子截取和局部生成逻辑可在本题单分别检查。",
  }),
  ex({
    id: "tile-kind",
    title: "评分器按字符识别地块",
    status: "course",
    path: base + "AutograderBuddy.java",
    start: 35,
    end: 49,
    summary: "课程入口按地块字符分类。WATER 的字符不在地板列表内，CELL 则与 LOCKED_DOOR 共用 █。",
    related: { label: "查看地块字符", path: "proj3/src/tileengine/Tileset.java", start: 20, end: 36 },
    fields: [
      select("tile", "地块", [
        "WATER",
        "FLOOR",
        "AVATAR",
        "FLOWER",
        "WALL",
        "LOCKED_DOOR",
        "UNLOCKED_DOOR",
        "CELL",
        "NOTHING",
      ]),
      select("method", "判断方法", ["isGroundTile", "isBoundaryTile"]),
    ],
    action: "判断地块",
    run(v) {
      const glyph = {
        WATER: "≈",
        FLOOR: "·",
        AVATAR: "@",
        FLOWER: "❀",
        WALL: "#",
        LOCKED_DOOR: "█",
        UNLOCKED_DOOR: "▢",
        CELL: "█",
        NOTHING: " ",
      };
      const ground = v.method === "isGroundTile",
        choices = ground ? ["FLOOR", "AVATAR", "FLOWER"] : ["WALL", "LOCKED_DOOR", "UNLOCKED_DOOR"],
        rows = [];
      for (const [i, name] of choices.entries()) {
        const yes = glyph[v.tile] === glyph[name],
          line = (ground ? 36 : 46) + i;
        rows.push(
          step(
            v.tile + " 与 " + name + " 的字符" + (yes ? "相同。" : "不同。"),
            line,
            line,
            [glyph[v.tile], glyph[name]],
            [0, 1],
          ),
        );
        if (yes) return output(true, rows);
      }
      return output(false, rows);
    },
  }),
];
