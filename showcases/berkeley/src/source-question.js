// Build source-reading prompts from the pinned file, including genuinely empty submissions.
export function sourceQuestion(raw, first = 1, last = first) {
  const lines = raw.split(/\r?\n/);
  const usable = lines
    .slice(Math.max(0, first - 1), Math.max(first, last))
    .map((text, i) => ({ number: first + i, text: text.trim() }))
    .filter((l) => l.text);
  if (!usable.length)
    return {
      prompt: "这个文件范围里有多少行非空内容？",
      answer: "0 行",
      options: ["0 行", "1 行", "至少 2 行"],
      explain: "当前提交在这个范围里没有非空行。",
    };
  const tests = [
    [
      (l) => /\breturn\s+(?:null|false|true|-?1|0)\s*;/.test(l.text),
      (l) => "找出固定返回值 " + l.text.match(/\breturn\s+([^;]+)/)[1] + " 所在的行。",
    ],
    [
      (l) =>
        /YOUR (?:CODE|IMPLEMENTATION) HERE|raise NotImplemented|assert False|\bpass\b|\bTODO\b/i.test(
          l.text,
        ),
      () => "找出第一处标注待实现的源码行。",
    ],
    [
      (l) => /^\s*(?:public |private |protected |def |class |\(define )/.test(l.text),
      () => "找出下面这条声明在原文件中的位置。",
    ],
  ];
  const rule = tests.find(([test]) => usable.some(test));
  const found = rule ? usable.find(rule[0]) : usable[0];
  const distractors = usable
    .filter((l) => l.number !== found.number && (!rule || !rule[0](l)))
    .slice(0, 2);
  if (distractors.length < 2) {
    for (const n of [found.number - 1, found.number + 1, found.number + 2]) {
      if (n > 0 && n <= lines.length && n !== found.number && !distractors.some((l) => l.number === n))
        distractors.push({ number: n });
      if (distractors.length >= 2) break;
    }
  }
  const label = (n) => "L" + n;
  return {
    prompt: rule ? rule[1](found) : "找出这条语句在原文件中的位置。",
    excerpt: found.text,
    line: found.number,
    answer: label(found.number),
    options: [...new Set([...distractors.map((l) => l.number), found.number])]
      .sort((a, b) => a - b)
      .map(label),
    explain: "原提交的第 " + found.number + " 行保存了这条语句。",
  };
}
