import { bracket, check, decimals, exercise, field, number, output, simple, step } from "./common.js";

const path = "proj1c/src/gh2/GuitarString.java";
const frequency = number("frequency", "弦频率（Hz）", 220, 20, 22050);
const samples = field("samples", "队首采样片段", "0.40,0.20,-0.10");
const ex = (c) => exercise({ path, ...c });
const format = (n) =>
  Number(n.toFixed(8)) === 0 ? "0.00" : n.toFixed(8).replace(/(\.\d{2,}?)0+$/, "$1");
function readSamples(text) {
  const values = decimals(text, 12);
  check(
    values.length >= 1 && values.every((n) => n >= -0.5 && n <= 0.5),
    "请填入 1 至 12 个介于 −0.5 与 0.5 的采样。",
  );
  return values;
}

export default [
  ex({
    id: "guitar-string",
    title: "吉他弦的采样更新",
    summary:
      "一次 tic 移出队首，用它和新队首的均值乘以 0.996，再写回队尾。输入给出队首片段，省略号代表其余采样。",
    start: 59,
    end: 73,
    fields: [frequency, samples],
    action: "计算一次采样",
    related: {
      label: "课程如何核对一次采样更新",
      path: "proj1c/tests/TestGuitarString.java",
      start: 59,
      end: 82,
    },
    run(v) {
      const queue = readSamples(v.samples);
      const capacity = Math.round(44100 / Number(v.frequency));
      check(
        queue.length >= 2 && queue.length <= capacity,
        `请填至少 2 个、至多 ${Math.min(12, capacity)} 个队首采样。`,
      );
      const [old, front] = queue,
        average = (old + front) / 2,
        next = average * 0.996;
      const visible = queue.slice(1).map(format);
      if (queue.length < capacity) visible.push("…");
      const updated = [...visible, format(next)];
      return output(
        `新队尾 ${format(next)} · 新队首 ${format(front)} · 缓冲区 ${capacity} 个采样`,
        [
          step(`记住并移出旧队首 ${format(old)}，${format(front)} 成为新队首。`, 63, 64, visible, [0]),
          step(`(${format(old)} + ${format(front)}) ÷ 2 × 0.996 = ${format(next)}。`, 66, 66, visible, [
            0,
          ]),
          step(`将 ${format(next)} 放入队尾，缓冲区长度恢复为 ${capacity}。`, 67, 67, updated, [
            updated.length - 1,
          ]),
        ],
        updated,
      );
    },
  }),
  ex({
    id: "guitar-buffer",
    title: "按频率建立采样队列",
    summary: "构造函数把 44100 除以频率，四舍五入得到容量，再逐个填入零。",
    start: 14,
    end: 32,
    fields: [frequency],
    action: "建立缓冲区",
    run(v) {
      const f = Number(v.frequency),
        capacity = Math.round(44100 / f);
      const cells = Array(Math.min(6, capacity)).fill("0.00");
      if (capacity > 6) cells.push("…");
      return output(
        `${capacity} 个采样 · 队首 0.00`,
        [
          step(`round(44100 / ${f}) = ${capacity}。`, 28, 28, [capacity], [0]),
          step("建立双向链表，并从队首填入零。", 29, 32, cells, [0]),
        ],
        cells,
      );
    },
  }),
  ex({
    id: "guitar-pluck",
    title: "拨弦时填入白噪声",
    summary:
      "给 Math.random() 一组可复查的返回值，数量等于示例缓冲区容量。每次从中减去 0.5，再用得到的噪声替换一项。",
    start: 37,
    end: 51,
    fields: [field("draws", "随机数序列，每项取 [0, 1)", "0.90,0.70,0.40,0.10")],
    action: "填入本次噪声",
    run(v) {
      const draws = decimals(v.draws, 10);
      check(
        draws.length >= 2 && draws.every((n) => n >= 0 && n < 1),
        "请填 2 至 10 个大于或等于 0、严格小于 1 的随机数。",
      );
      const queue = Array(draws.length).fill(0),
        rows = [];
      for (const d of draws) {
        const noise = d - 0.5;
        rows.push(step(`${simple(d)} − 0.5 得到 ${format(noise)}。`, 46, 47, queue.map(format)));
        const old = queue.shift();
        rows.push(step(`移出旧采样 ${format(old)}。`, 48, 49, queue.map(format)));
        queue.push(noise);
        rows.push(
          step(`把 ${format(noise)} 添加到队尾。`, 50, 50, queue.map(format), [queue.length - 1]),
        );
      }
      return output(bracket(queue.map(simple)), rows, queue.map(format));
    },
  }),
  ex({
    id: "guitar-sample",
    title: "读取当前队首采样",
    summary: "sample 调用 buffer.get(0)。同一缓冲区可以连续读取，访问本身不会移动指针。",
    start: 70,
    end: 74,
    fields: [samples],
    action: "读取采样",
    run(v) {
      const values = readSamples(v.samples),
        cells = values.map(format);
      return output(
        format(values[0]),
        [step(`读取下标 0，结果是 ${format(values[0])}。`, 71, 73, cells, [0])],
        cells,
      );
    },
  }),
];
