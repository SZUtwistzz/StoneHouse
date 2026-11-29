import { exercise, number, text, select, listField, requireInput, step, output, py } from "./shared.js";

const item = (...args) => exercise("ants", ...args);
const hpField = (key, label, val) => number(key, label, val, 1, 40);
const rounds = (v) => number("rounds", "行动次数", v, 1, 12);
const beeList = (v) => listField("bees", "同格各蜜蜂生命", v, 12, 1, 30);
const beeInfo = (h) => h.map((value, i) => `蜂 ${i + 1} · ${value}${value <= 0 ? "（移除）" : ""}`);
const food = (n, k) => [`食物 ${n}`, `回合 ${k}`];

function targetSearch(v, ranged) {
  const steps = [],
    lower = v.kind === "长程" ? 5 : v.kind === "短程" ? 0 : -1,
    upper = v.kind === "短程" ? 3 : Infinity;
  const cells = Array.from(
    { length: 9 },
    (_, i) => `${i}${i === 0 ? " · 投手" : ""}${i === v.pos ? " · 蜂" : ""}`,
  );
  const hive = v.end !== "末格没有入口";
  if (hive) cells.push(v.pos === 9 ? "蜂巢 · 蜂" : "蜂巢");
  requireInput(v.pos !== 9 || hive, "未连接蜂巢时，蜜蜂格须在 0 到 8 之间。");
  if (ranged) {
    if (v.kind === "短程")
      steps.push(step("短程的射程是 0 至 3 格，端点也可命中。", 229, 232, ["0", "1", "2", "3"], [0, 3]));
    else steps.push(step("长程的下限为 5，继承投手的无穷上限。", 242, 245, ["5", "∞"], [0]));
  }
  for (let i = 0; i < (hive ? 9 : 8); i++) {
    const hit = i === v.pos && i >= lower && i <= upper;
    steps.push(
      step(
        hit
          ? `距离 ${i} 有一只蜂，符合射程，返回该目标。`
          : i === v.pos
            ? `第 ${i} 格有蜂，但超出射程，继续沿 entrance 前进。`
            : `第 ${i} 格为空，沿 entrance 移到下一格。`,
        hit ? 193 : 192,
        hit ? 195 : 197,
        cells,
        [i],
      ),
    );
    if (hit) return output(`命中第 ${i} 格的蜜蜂`, steps, cells, [i]);
  }
  steps.push(
    step(
      hive
        ? "到达蜂巢，没有可继续走的入口，返回 None。"
        : "末格没有入口，while 在检查这格的蜜蜂前结束。",
      192,
      198,
      cells,
      [cells.length - 1],
    ),
  );
  return output("None · 没有可选目标", steps, cells, []);
}
const rangeFields = () => [
  number("pos", "蜜蜂所在格（9 为蜂巢）", 3, 0, 9),
  select("end", "通道终点", ["末格连接蜂巢", "末格没有入口"]),
];

function container({ state, incoming, food }) {
  const empty = state === "空",
    child = incoming === "采集蚁",
    possible = empty && child,
    steps = [];
  steps.push(
    step(
      `${empty ? "容器有空位" : "容器已有住客"}，${child ? "待放入者是普通蚂蚁" : "待放入者也是容器"}。can_contain 返回 ${possible ? "True" : "False"}。`,
      332,
      possible ? 333 : 335,
      [state, incoming],
    ),
  );
  if (!possible) return output("False · 无法容纳", steps);
  steps.push(step("将采集蚁存入 ant_contained。", 339, 342, ["容器", incoming], [1]));
  steps.push(
    step(
      `容器把行动交给采集蚁，食物从 ${food} 增至 ${food + 1}。`,
      360,
      364,
      ["容器", "采集蚁", `食物 ${food + 1}`],
      [1, 2],
    ),
  );
  return output(`True · 收入采集蚁，食物 ${food + 1}`, steps);
}

function fire({ health, hit, bees }) {
  const steps = [];
  bees.forEach((_, i) => {
    bees[i] -= hit;
    steps.push(step(`向蜂 ${i + 1} 反弹 ${hit} 点，剩 ${bees[i]}。`, 272, 273, beeInfo(bees), [i]));
  });
  if (health <= hit) {
    bees.forEach((hp, i) => {
      if (hp > 0) {
        bees[i] -= 3;
        steps.push(step(`火蚁将死亡，仍在格内的蜂 ${i + 1} 再受 3 点。`, 275, 277, beeInfo(bees), [i]));
      }
    });
  }
  const hp = health - hit;
  steps.push(
    step(
      `调用父类扣去 ${hit} 点，火蚁生命变为 ${hp}${hp <= 0 ? "，从地点移除" : ""}。`,
      health <= hit ? 278 : 279,
      health <= hit ? 278 : 280,
      [`火蚁 ${hp}`, ...beeInfo(bees)],
      [0],
    ),
  );
  return output(`火蚁 ${hp} · 蜜蜂 ${py(bees)}`, steps);
}
function queen({ kind, bee, rounds, hit }) {
  const container = kind === "坦克内的投手",
    original = kind === "火蚁" ? 3 : 1;
  let doubled = false,
    back = original,
    outer = container ? 1 : null;
  const steps = [];
  for (let i = 0; i < rounds; i++) {
    if (bee > 0) {
      bee--;
      steps.push(
        step(
          `第 ${i + 1} 次行动，蚁后向前方唯一目标投叶，蜜蜂生命 ${bee}。`,
          443,
          443,
          [`蜜蜂 ${bee}`],
          [0],
        ),
      );
    } else steps.push(step(`第 ${i + 1} 次行动，蚁后前方没有目标。`, 443));
    steps.push(step("从蚁后所在格的出口走向后方一格。", 444, 446, ["蚁后", kind], [1]));
    if (!doubled) {
      if (container) {
        outer *= 2;
        steps.push(step(`先把外层坦克的伤害提升到 ${outer}。`, 447, 448, ["坦克", outer], [1]));
      }
      back *= 2;
      doubled = true;
      steps.push(
        step(
          `${container ? "容器内部的投手" : kind}的伤害从 ${original} 加倍到 ${back}。`,
          container ? 449 : 447,
          container ? 452 : 448,
          [kind, back],
          [1],
        ),
      );
    } else
      steps.push(
        step("is_doubled 已经为真，这名队友保留原有加成。", 446, container ? 452 : 448, [kind, back]),
      );
  }
  if (hit > 0) {
    const hp = 1 - hit;
    steps.push(
      step(`另向蚁后施加 ${hit} 点伤害，生命 ${hp}，触发 ants_lose()。`, 463, 465, [`蚁后 ${hp}`], [0]),
    );
    return output("AntsLoseException · 蚁后阵亡", steps);
  }
  return output(`队友伤害 ${back}${container ? `，坦克伤害 ${outer}` : ""}，前方蜂生命 ${bee}`, steps);
}

function laser({ targets, previous }) {
  const rows = targets.trim() ? targets.trim().split("\n") : [];
  requireInput(rows.length <= 20, "最多可放置 20 个目标。");
  const insects = rows.map((row, index) => {
    const [d, kind, hp, ...extra] = row.trim().split(/\s+/u),
      distance = Number(d),
      health = Number(hp);
    requireInput(
      !extra.length &&
        Number.isInteger(distance) &&
        distance >= 0 &&
        distance <= 16 &&
        ["蜂", "蚁", "容器", "内蚁"].includes(kind) &&
        Number.isInteger(health) &&
        health > 0 &&
        health <= 50,
      "每行填写「距离 类型 生命」，类型可选蜂、蚁、容器、内蚁。距离 0 至 16，生命 1 至 50。",
    );
    return { distance, kind, health, index };
  });
  for (const distance of new Set(insects.map((i) => i.distance))) {
    const cell = insects.filter((i) => i.distance === distance),
      hosts = cell.filter((i) => ["蚁", "容器"].includes(i.kind));
    const inner = cell.filter((i) => i.kind === "内蚁");
    requireInput(
      hosts.length <= 1 &&
        inner.length <= 1 &&
        (!inner.length || hosts[0]?.kind === "容器") &&
        (distance !== 0 || (!inner.length && hosts[0]?.kind !== "蚁")),
      "每格至多一名外层蚂蚁。内蚁须有容器，同格的激光蚁已经占用容器内的位置。",
    );
  }
  const order = { 蜂: 0, 蚁: 1, 容器: 1, 内蚁: 2 };
  insects.sort((a, b) => a.distance - b.distance || order[a.kind] - order[b.kind] || a.index - b.index);
  let shots = previous;
  const steps = [];
  const cells = () => insects.map((i) => `${i.distance}格·${i.kind} ${i.health}`);
  insects.forEach((insect, i) => {
    const damage = 2 - insect.distance * 0.25 - shots * 0.0625;
    steps.push(
      step(
        `距离 ${insect.distance}，此前已有效射击 ${shots} 次，算出伤害 ${damage}。`,
        540,
        542,
        [2, insect.distance, shots, damage],
        [3],
      ),
    );
    insect.health -= damage;
    if (damage !== 0) shots++;
    steps.push(
      step(
        `向${insect.kind}结算 ${damage} 点，生命现在为 ${insect.health}。`,
        547,
        damage ? 551 : 550,
        cells(),
        [i],
      ),
    );
  });
  if (!steps.length) steps.push(step("前方为空，目标表不含昆虫。", 518, 537));
  return output(`${cells().join("、") || "无目标"} · 有效射击 ${shots} 次`, steps);
}

export default [
  item(
    "thrower-range",
    "04 · 短程与长程投手",
    "沿通道放一只蜜蜂，查看短程投手在距离 3 与 4 时为何选出不同结果。",
    183,
    245,
    [select("kind", "投手种类", ["短程", "长程"]), ...rangeFields()],
    (v) => targetSearch(v, true),
    { action: "寻找目标" },
  ),
  item(
    "harvester",
    "01 · 采集食物",
    "采集蚁每次行动增加一份食物，部署费用为 2。初始食物从部署完成后算起。",
    155,
    170,
    [number("food", "部署后的食物", 2, 0, 50), rounds(3)],
    ({ food: initial, rounds }) => {
      let count = initial;
      const steps = [];
      for (let i = 1; i <= rounds; i++) {
        count++;
        steps.push(
          step(`第 ${i} 次采集，食物从 ${count - 1} 变为 ${count}。`, 167, 169, food(count, i), [0]),
        );
      }
      return output(count, steps);
    },
  ),
  item(
    "place-entrance",
    "02 · 连接通道入口",
    "构造新地点时，让旧出口的 entrance 回指新地点，从两个方向检查连线。",
    12,
    32,
    [number("count", "通道地点数", 4, 1, 9)],
    ({ count }) => {
      const names = [],
        steps = [];
      for (let i = 0; i < count; i++) {
        names.push(`P${i}`);
        steps.push(
          step(
            i
              ? `建立 P${i}，其 exit 是 P${i - 1}。旧地点 entrance 改指 P${i}。`
              : "建立首个地点 P0，暂时没有出口。",
            i ? 30 : 22,
            i ? 31 : 26,
            names,
            i ? [i - 1, i] : [0],
          ),
        );
      }
      return output(names.join(" ⇄ "), steps);
    },
  ),
  item(
    "nearest-bee",
    "03 · 找最近的蜜蜂",
    "投手从自身所在格出发，逐格沿 entrance 查找。蜂巢中的蜜蜂不参与索敌。",
    173,
    208,
    rangeFields(),
    (v) => targetSearch({ ...v, kind: "普通" }, false),
    { action: "沿入口查找" },
  ),
  item(
    "fire-ant",
    "05 · 火蚁反伤",
    "先向同格蜜蜂反弹这次伤害。若火蚁因此阵亡，仍存活的蜜蜂再承受 3 点。",
    248,
    282,
    [hpField("health", "火蚁生命", 3), number("hit", "来袭伤害", 3, 0, 30), beeList("2 5 9")],
    fire,
  ),
  item(
    "wall-ant",
    "06 · 坚果墙承伤",
    "WallAnt 的默认生命为 4。逐次叮咬，观察继承的减血行为何时将它从地点移除。",
    286,
    291,
    [hpField("hp", "墙的初始生命", 4), listField("hits", "逐次叮咬伤害", "1 1 1 1", 12, 1, 30)],
    ({ hp, hits }) => {
      const steps = [step(`构造 WallAnt，把生命 ${hp} 交给父类。`, 290, 291, [hp], [0])];
      for (const hit of hits) {
        hp -= hit;
        steps.push(
          step(
            `被叮咬 ${hit} 点，剩余生命 ${hp}${hp <= 0 ? "，地点移除这只蚁" : ""}。`,
            76,
            hp <= 0 ? 79 : 77,
            [hp],
            [0],
          ),
        );
        if (hp <= 0) break;
      }
      return output(`生命 ${hp} · ${hp <= 0 ? "已移除" : "继续阻挡"}`, steps);
    },
  ),
  item(
    "hungry-ant",
    "07 · 吞食与咀嚼",
    "同格放入生命相同的蜜蜂，吞下一只后用三次行动咀嚼，再次选择目标。",
    297,
    316,
    [number("bees", "同格蜜蜂数", 3, 0, 16), number("chew", "初始剩余咀嚼次数", 0, 0, 3), rounds(5)],
    ({ bees, chew, rounds }) => {
      const steps = [];
      for (let i = 1; i <= rounds; i++) {
        if (chew) {
          chew--;
          steps.push(
            step(
              `第 ${i} 次行动用于咀嚼，还剩 ${chew} 次。`,
              307,
              308,
              [`蜂 ${bees}`, `咀嚼 ${chew}`],
              [1],
            ),
          );
        } else if (bees) {
          bees--;
          chew = 3;
          steps.push(
            step(`第 ${i} 次吞下一只蜂，咀嚼计时设为 3。`, 310, 314, [`蜂 ${bees}`, "咀嚼 3"], [0, 1]),
          );
        } else steps.push(step("同格没有蜂，本次行动结束。", 310, 311, ["蜂 0"]));
      }
      return output(`蜜蜂 ${bees} · 待咀嚼 ${chew} 次`, steps);
    },
  ),
  item(
    "container",
    "08a · 容纳与转交行动",
    "先验证容器空位和对象类型，再让容器转交一次采集行动。",
    319,
    365,
    [
      select("state", "当前容器", ["空", "已装一只蚁"]),
      select("incoming", "尝试放入", ["采集蚁", "另一个容器"]),
      number("food", "食物", 2, 0, 50),
    ],
    container,
  ),
  item(
    "place-two-ants",
    "08b · 两只蚁共用一格",
    "改变放置顺序，看地点的 ant 最终指向谁。两个普通蚂蚁相遇时触发断言。",
    119,
    134,
    [select("first", "先放入", ["采集蚁", "保镖"]), select("next", "再放入", ["保镖", "采集蚁"])],
    ({ first, next }) => {
      const steps = [step(`空地点先放入${first}。`, 120, 121, [first], [0])];
      if (first === next)
        return output("AssertionError: Too many ants in tunnel_0_0", [
          ...steps,
          step("两者无法互相容纳，触发地点人数断言。", 129, 130, [first, next]),
        ]);
      const existing = first === "保镖";
      steps.push(
        step(
          existing ? "原有保镖把新采集蚁收入内部。" : "新保镖收入已有采集蚁，并替换地点的直接引用。",
          existing ? 124 : 126,
          existing ? 125 : 128,
          ["外 · 保镖", "内 · 采集蚁"],
          [0, 1],
        ),
      );
      return output("place.ant = 保镖，ant_contained = 采集蚁", steps);
    },
  ),
  item(
    "bodyguard",
    "08c · 保镖保护",
    "保镖默认 2 点生命。同格的采集蚁受到保护，外层容器死亡时它会留在地点中。",
    345,
    378,
    [hpField("hp", "保镖初始生命", 2), number("hit", "对保镖的一次伤害", 2, 0, 12)],
    ({ hp, hit }) => {
      const steps = [step(`构造保镖，初始生命 ${hp}。`, 375, 377, [hp, "采集蚁"])];
      hp -= hit;
      steps.push(step(`保镖承受 ${hit} 点，剩余 ${hp}。`, 76, hp <= 0 ? 79 : 77, [hp, "采集蚁"], [0]));
      if (hp <= 0)
        steps.push(step("移除外层容器，地点改为直接指向原来的采集蚁。", 350, 355, ["采集蚁"], [0]));
      return output(hp <= 0 ? "地点中留下采集蚁" : `保镖生命 ${hp}，采集蚁仍在容器中`, steps);
    },
  ),
  item(
    "tank-ant",
    "09 · 坦克群体攻击",
    "先对同格每只蜂造成一点伤害，再让容器内的蚂蚁执行自己的行动。",
    382,
    396,
    [
      beeList("1 2 3"),
      select("child", "容器内部", ["采集蚁", "空"]),
      number("food", "初始食物", 2, 0, 50),
    ],
    ({ bees, child, food }) => {
      const steps = [];
      bees.forEach((_, i) => {
        bees[i]--;
        steps.push(step(`蜂 ${i + 1} 扣 1 点，剩 ${bees[i]}。`, 391, 393, beeInfo(bees), [i]));
      });
      if (child === "采集蚁") {
        food++;
        steps.push(step(`采集蚁得到行动机会，食物变为 ${food}。`, 394, 395, [`食物 ${food}`]));
      } else steps.push(step("容器内为空，无需转交行动。", 394));
      return output(`蜜蜂 ${py(bees)} · 食物 ${food}`, steps);
    },
  ),
  item(
    "water",
    "10 · 水域准入",
    "地点先完成添加，再检查 is_waterproof。陆生蚂蚁会失去当前全部生命。",
    399,
    410,
    [select("kind", "放入水中的昆虫", ["采集蚁", "蜜蜂", "潜水投手"]), hpField("hp", "初始生命", 3)],
    ({ kind, hp }) => {
      const dry = kind === "采集蚁",
        steps = [step(`先把${kind}添加到水域。`, 407, 407, [kind, hp])];
      steps.push(
        step(
          dry ? "is_waterproof 为 False，扣去全部生命。" : "防水属性为 True，保留在水域。",
          408,
          dry ? 409 : 408,
          [kind, dry ? 0 : hp],
          [1],
        ),
      );
      return output(dry ? "生命 0 · 已移除" : `生命 ${hp} · 留在水域`, steps);
    },
  ),
  item(
    "scuba-thrower",
    "11 · 潜水投手",
    "潜水投手花费 6 份食物，具有防水属性，并继承普通投手的投叶行动。",
    412,
    421,
    [hpField("bee", "水域前方蜜蜂生命", 2), rounds(2)],
    ({ bee, rounds }) => {
      const steps = [step("读取潜水投手的防水属性，水域保留了它。", 414, 420, ["Scuba", "防水"])];
      for (let i = 1; i <= rounds; i++) {
        if (bee > 0) {
          bee--;
          steps.push(step(`第 ${i} 次投叶，唯一目标剩 ${bee} 点生命。`, 201, 208, [bee], [0]));
        } else steps.push(step(`第 ${i} 次行动没有可攻击的目标。`, 203, 203, ["None"]));
      }
      return output(`蜜蜂生命 ${bee}`, steps);
    },
  ),
  item(
    "queen-ant",
    "12 · 蚁后与后方队友",
    "蚁后先投叶，再沿出口为后方队友和容器内的蚂蚁加倍。每个对象只加倍一次。",
    424,
    466,
    [
      select("kind", "后方一格", ["投手", "坦克内的投手", "火蚁"]),
      hpField("bee", "前方蜜蜂生命", 3),
      rounds(2),
      number("hit", "行动后蚁后承伤", 0, 0, 8),
    ],
    queen,
  ),
  item(
    "ninja-ant",
    "选做 1 · 忍者与通行",
    "忍者攻击同格所有蜜蜂。活下来的蜂在自己的回合能经过这名不阻路的蚂蚁。",
    475,
    495,
    [beeList("1 3 2")],
    ({ bees }) => {
      const steps = [];
      bees.forEach((_, i) => {
        bees[i]--;
        steps.push(step(`忍者攻击蜂 ${i + 1}，生命变为 ${bees[i]}。`, 492, 494, beeInfo(bees), [i]));
      });
      const live = bees.filter((x) => x > 0).length;
      if (live)
        steps.push(
          step(
            `${live} 只幸存的蜜蜂检查 blocks_path，忍者不会阻挡它们移动。`,
            574,
            579,
            ["忍者", `通行 ${live}`],
            [1],
          ),
        );
      else steps.push(step("同格没有存活的蜜蜂。", 492, 494));
      return output(`蜜蜂生命 ${py(bees)} · ${live} 只可通行`, steps);
    },
  ),
  item(
    "laser-ant",
    "选做 2 · 激光衰减",
    "按格距与已射击数扣减伤害。同格先结算蜜蜂，再结算外层和内层蚂蚁。在远距离，公式可能给出负值。",
    502,
    551,
    [
      text("targets", "每行填写「距离 类型 生命」", "0 蜂 2\n3 蜂 2\n3 蜂 2\n4 蚁 2\n5 蜂 2", 480, true),
      number("previous", "此前有效射击数", 0, 0, 40),
    ],
    laser,
    { status: "debug" },
  ),
  item(
    "turn-order",
    "课程框架 · 一轮的行动顺序",
    "单条通道里只有一名普通投手和一只蜂。依次观察投叶、时钟推进，以及蜜蜂的行动。",
    689,
    721,
    [number("pos", "蜜蜂起始距离", 1, 0, 8), hpField("hp", "蜜蜂生命", 2)],
    ({ pos, hp }) => {
      const steps = [];
      steps.push(step("蜂群策略结束，暂停等待玩家布置。", 710, 711, ["蜜蜂已在场", "可布置"]));
      hp--;
      steps.push(step(`轮到投手，蜜蜂生命降为 ${hp}。`, 689, 692, [`投手 1`, `蜂 ${hp}`], [1]));
      steps.push(step("时间推进一格，第二次暂停等待动画。", 712, 714, ["时间 1"]));
      if (!hp) {
        steps.push(step("活动蜂数归零，触发 AntsWinException。", 698, 702, ["蜂 0"]));
        return output("蚂蚁胜利", steps);
      }
      const state = pos ? `蜜蜂移至距离 ${pos - 1} 的格子` : "蜜蜂叮咬同格投手，投手阵亡";
      steps.push(step(`${state}。`, 694, 697, [state]));
      return output(state, steps);
    },
    { status: "course" },
  ),
];
