import { bracket, check, exercise, field, integer, number, output, select, step } from "./common.js";

const base = "proj3/src/core/";
const rectangle = base + "Rectangle.java",
  roomFile = base + "Room.java";
const seedField = field("seed", "Java long 随机种子", "0");
const widthHeight = (w, h) => [
  number("width", "矩形宽度", w, 1, 101),
  number("height", "矩形高度", h, 1, 61),
];
const box = (x, y, w, h) => ({ x, y, w, h });
const boxText = (r) => `(${r.x}, ${r.y}) · ${r.w} × ${r.h}`;
const rectFrame = (bounds, rects, active = [], kind = "partition") => ({
  bounds,
  rects: rects.map((r) => ({ ...box(r.x, r.y, r.w, r.h), kind, active: active.includes(r) })),
});
const boundsFor = (r) => box(0, 0, r.x + r.w + 3, r.y + r.h + 3);
const rootFrom = (v) => box(3, 3, integer(v.width, "宽度"), integer(v.height, "高度"));

// java.util.Random uses a 48-bit LCG. Java's two nextInt overloads take
// different paths for a power-of-two bound, so room offsets and maze choices use separate methods.
export class JavaRandom {
  constructor(value) {
    const s = String(value).trim();
    check(/^[+-]?\d{1,20}$/.test(s), "随机种子需要填一个带符号的 64 位整数。");
    const n = BigInt(s);
    check(n >= -(1n << 63n) && n < 1n << 63n, "随机种子超出 Java long 范围。");
    this.state = BigInt.asUintN(48, n ^ 0x5deece66dn);
  }
  bits(n) {
    this.state = BigInt.asUintN(48, this.state * 0x5deece66dn + 11n);
    return Number(this.state >> BigInt(48 - n));
  }
  double() {
    return (this.bits(26) * 134217728 + this.bits(27)) / 9007199254740992;
  }
  bool() {
    return this.bits(1) === 1;
  }
  int(bound, twoArguments = false) {
    if ((bound & (bound - 1)) === 0) {
      return twoArguments
        ? this.bits(32) & (bound - 1)
        : Math.floor((bound * this.bits(31)) / 2147483648);
    }
    let u, r;
    do {
      u = twoArguments ? this.bits(32) >>> 1 : this.bits(31);
      r = u % bound;
    } while (u + (bound - 1) - r >= 2147483648);
    return r;
  }
}

function splitTree(rect, rand, onSplit) {
  if (rect.w * rect.h <= 50 || rect.h < 12 || rect.w < 12) return [rect];
  const ratio = 0.4 + (0.6 - 0.4) * rand.double();
  const vertical = rect.w > 1.5 * rect.h || (!(rect.h > 1.5 * rect.w) && rand.bool());
  const cut = Math.trunc((vertical ? rect.w : rect.h) * ratio);
  const a = vertical ? box(rect.x, rect.y, cut, rect.h) : box(rect.x, rect.y, rect.w, cut);
  const b = vertical
    ? box(rect.x + cut, rect.y, rect.w - cut, rect.h)
    : box(rect.x, rect.y + cut, rect.w, rect.h - cut);
  onSplit?.(rect, a, b, vertical, ratio);
  return [...splitTree(a, rand, onSplit), ...splitTree(b, rand, onSplit)];
}

const split = exercise({
  id: "rectangle-split",
  title: "用种子逐次分割矩形",
  path: rectangle,
  start: 30,
  end: 82,
  summary:
    "默认根区从 (3, 3) 开始，大小 95 × 55，来自 World.generate。每步沿递归顺序切一刀，面积或边长达停止条件时成为叶区。",
  fields: [seedField, ...widthHeight(95, 55)],
  action: "分割一次",
  advanceAction: true,
  related: { assignment: "proj3", exercise: "collect-rooms", label: "查看这些叶区如何生成房间" },
  run(v) {
    const root = rootFrom(v),
      bounds = boundsFor(root),
      random = new JavaRandom(v.seed),
      visible = [root],
      rows = [];
    const initial = {
      result: "待分割的根区 " + boxText(root),
      cells: [boxText(root)],
      geometry: rectFrame(bounds, [root], [root]),
    };
    const leaves = splitTree(root, random, (old, a, b, vertical, ratio) => {
      visible.splice(visible.indexOf(old), 1, a, b);
      const geometry = rectFrame(bounds, visible, [a, b]);
      rows.push(
        step(
          `${vertical ? "竖" : "横"}切 ${old.w} × ${old.h} 的分区，比例 ${ratio.toFixed(4)}，得到 ${a.w} × ${a.h} 和 ${b.w} × ${b.h}。`,
          vertical ? 66 : 72,
          vertical ? 69 : 75,
          [boxText(a), boxText(b)],
          [0, 1],
          { geometry },
        ),
      );
    });
    const geom = rectFrame(bounds, leaves);
    if (!rows.length)
      rows.push(
        step("面积不超过 50，或至少一条边短于 12，根区就是叶区。", 32, 33, [boxText(root)], [0], {
          geometry: geom,
        }),
      );
    return output(`${leaves.length - 1} 次分割 · ${leaves.length} 个叶区`, rows, leaves.map(boxText), {
      geometry: geom,
      initial,
    });
  },
});

function generateRoom(leaf, random) {
  const ratio = () => 0.2 + (0.4 - 0.2) * random.double();
  const w = Math.trunc(leaf.w * ratio()) * 2 + 1,
    h = Math.trunc(leaf.h * ratio()) * 2 + 1;
  const bx = Math.trunc((leaf.w - w) / 2),
    by = Math.trunc((leaf.h - h) / 2);
  if (bx <= 0) return { w, h, bx, by, error: 90 };
  const x = leaf.x + random.int(bx, true) * 2 + 1;
  if (by <= 0) return { w, h, bx, by, x, error: 91 };
  const y = leaf.y + random.int(by, true) * 2 + 1;
  return { w, h, bx, by, x, y, room: box(x, y, w, h) };
}
const errorText = (r) =>
  `IllegalArgumentException · ${r.error === 90 ? "横" : "纵"}向 nextInt(0, ${r.error === 90 ? r.bx : r.by}) 的上界必须大于 0。`;
const leafRoom = exercise({
  id: "leaf-room",
  title: "在一个叶区中生成房间",
  path: rectangle,
  start: 84,
  end: 103,
  status: "partial",
  summary:
    "源码用两次随机留边比例得到奇数宽高，再抽取相对偏移。很窄的叶区可能给 nextInt 传入非正上界，示例会停在出错行。",
  fields: [seedField, ...widthHeight(10, 9)],
  action: "生成这个房间",
  run(v) {
    const leaf = rootFrom(v),
      bounds = boundsFor(leaf),
      r = generateRoom(leaf, new JavaRandom(v.seed)),
      rows = [];
    const old = rectFrame(bounds, [leaf], [leaf]);
    rows.push(
      step(`两次取比例并截断，房间尺寸为 ${r.w} × ${r.h}。`, 86, 87, [r.w, r.h], [0, 1], {
        geometry: old,
      }),
    );
    if (r.error) {
      rows.push(
        step(errorText(r), r.error, r.error, [r.error === 90 ? r.bx : r.by], [0], { geometry: old }),
      );
      return output(errorText(r), rows, [], { geometry: old });
    }
    const geometry = rectFrame(bounds, [r.room], [r.room], "room");
    rows.push(
      step(
        `横纵向的随机上界分别是 ${r.bx}、${r.by}，房间左下角为 (${r.x}, ${r.y})。`,
        90,
        91,
        [r.x, r.y],
        [0, 1],
        { geometry },
      ),
    );
    rows.push(step("用这个左下角、宽和高建立 Room。", 93, 95, [boxText(r.room)], [0], { geometry }));
    return output(boxText(r.room), rows, [boxText(r.room)], { geometry });
  },
});
const collect = exercise({
  id: "collect-rooms",
  title: "按叶区顺序收集房间",
  path: rectangle,
  start: 84,
  end: 134,
  status: "partial",
  summary:
    "同一随机数生成器先完成整棵分割树，再从左到右遍历叶区。每次抽样低于 0.8 才生成房间，坐标边界错误会中止这次调用。",
  fields: [seedField, ...widthHeight(32, 20)],
  action: "逐区生成房间",
  related: { assignment: "proj3", exercise: "rectangle-split", label: "回看矩形分割" },
  run(v) {
    const root = rootFrom(v),
      bounds = boundsFor(root),
      random = new JavaRandom(v.seed),
      leaves = splitTree(root, random),
      rooms = [],
      rows = [];
    rows.push(
      step(`递归收集到 ${leaves.length} 个叶区，先左后右。`, 119, 127, leaves.map(boxText), [], {
        geometry: rectFrame(bounds, leaves),
      }),
    );
    for (const [i, leaf] of leaves.entries()) {
      const draw = random.double();
      if (draw >= 0.8) {
        rows.push(
          step(`叶区 ${i + 1} 抽到 ${draw.toFixed(4)}，保留空区。`, 110, 114, [boxText(leaf)], [0], {
            geometry: rectFrame(bounds, rooms, [], "room"),
          }),
        );
        continue;
      }
      const r = generateRoom(leaf, random);
      if (r.error) {
        const geom = rectFrame(bounds, rooms, [], "room");
        rows.push(
          step(`叶区 ${i + 1} 的偏移无法抽样。${errorText(r)}`, r.error, r.error, [boxText(leaf)], [0], {
            geometry: geom,
          }),
        );
        return output(errorText(r), rows, rooms.map(boxText), { geometry: geom });
      }
      rooms.push(r.room);
      rows.push(
        step(
          `叶区 ${i + 1} 抽到 ${draw.toFixed(4)}，加入房间 ${boxText(r.room)}。`,
          109,
          111,
          [boxText(r.room)],
          [0],
          { geometry: rectFrame(bounds, rooms, [r.room], "room") },
        ),
      );
    }
    const geometry = rectFrame(bounds, rooms, [], "room");
    rows.push(step(`返回 ${rooms.length} 个房间。`, 116, 116, rooms.map(boxText), [], { geometry }));
    return output(`${leaves.length} 个叶区 · ${rooms.length} 个房间`, rows, rooms.map(boxText), {
      geometry,
    });
  },
});

const center = (r) => [r.x + Math.trunc(r.w / 2), r.y + Math.trunc(r.h / 2)];
const randomPoint = (r, random) => [
  Math.trunc(r.x + r.w * random.double()),
  Math.trunc(r.y + r.h * random.double()),
];
const localRoom = exercise({
  id: "room-point",
  title: "取房间中心或随机坐标",
  path: roomFile,
  start: 12,
  end: 26,
  summary: "中心使用整数除法。房间内随机点用两个独立的随机数，分别换算成横坐标和纵坐标。",
  fields: [seedField, ...widthHeight(7, 5), select("mode", "取点方式", ["房间中心", "随机坐标"])],
  action: "取一个点",
  run(v) {
    const r = rootFrom(v),
      rand = new JavaRandom(v.seed),
      point = v.mode === "房间中心" ? center(r) : randomPoint(r, rand);
    return output(
      "(" + point.join(", ") + ")",
      [
        step("登记房间左下角 (3, 3) 和尺寸。", 12, 16, [boxText(r)]),
        step(
          `得到 (${point.join(", ")})。`,
          v.mode === "房间中心" ? 18 : 23,
          v.mode === "房间中心" ? 20 : 25,
          point,
          [0, 1],
        ),
      ],
      point,
    );
  },
});
const anchor = exercise({
  id: "room-anchor",
  title: "沿分割树选择房间锚点",
  path: rectangle,
  start: 137,
  end: 169,
  status: "partial",
  summary:
    "在一个双叶示例中选择有房的分支，再取中心或内部随机点。若整棵树都没有房，提交会进入无子节点的叶区。",
  fields: [
    seedField,
    select("rooms", "哪些分支有房间", ["两侧都有", "只有左侧", "只有右侧", "两侧皆空"]),
  ],
  action: "追踪锚点",
  run(v) {
    const rand = new JavaRandom(v.seed),
      left = box(1, 1, 5, 5),
      right = box(10, 1, 5, 5),
      rows = [];
    const l = ["两侧都有", "只有左侧"].includes(v.rooms),
      r = ["两侧都有", "只有右侧"].includes(v.rooms);
    rows.push(step(`hasRoom 检查两棵子树，得到 ${l} 和 ${r}。`, 161, 168, [l, r], [0, 1]));
    if (!l && !r)
      return output("NullPointerException · 空叶区的 leftChild 为 null。", [
        ...rows,
        step("没有左房间，走到空的右叶区。", 155, 157, ["右叶区"], [0]),
        step("空叶区继续访问 leftChild.hasRoom()。", 146, 146, ["null"], [0]),
      ]);
    const useLeft = l && (!r || rand.bool()),
      chosen = useLeft ? left : right;
    rows.push(
      step(
        `进入${useLeft ? "左" : "右"}子树。`,
        l && r ? 149 : l ? 152 : 155,
        l && r ? 151 : l ? 154 : 157,
        [boxText(chosen)],
        [0],
      ),
    );
    const useCenter = rand.bool(),
      point = useCenter ? center(chosen) : randomPoint(chosen, rand);
    rows.push(
      step(
        useCenter ? "叶区有房，选中心点。" : "叶区有房，选一个房内随机点。",
        138,
        useCenter ? 140 : 142,
        point,
        [0, 1],
      ),
    );
    return output("(" + point.join(", ") + ")", rows, point);
  },
});
export const roomItems = [split, leafRoom, collect, localRoom, anchor];
