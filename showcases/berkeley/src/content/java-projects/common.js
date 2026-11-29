export const field = (key, label, value, type = "text") => ({ key, label, value: String(value), type });
export const number = (key, label, value, min, max) => ({
  ...field(key, label, value, "number"),
  min,
  max,
});
export const select = (key, label, options, value = options[0]) => ({
  ...field(key, label, value, "select"),
  options,
});

class InputIssue extends Error {}
export function check(condition, message) {
  if (!condition) throw new InputIssue(message);
}

export function exercise(config) {
  const { run, fields = [], ...rest } = config;
  const entry = { status: "ready", fields, ...rest };
  if (!run) return entry;
  const defaults = Object.fromEntries(fields.map((f) => [f.key, f.value]));
  entry.run = (changes = {}) => {
    const values = { ...defaults, ...changes };
    try {
      for (const f of fields) {
        const value = String(values[f.key] ?? "");
        check(value.length <= 3000, "每项输入最多 3000 个字符。");
        if (f.type === "number") {
          const n = Number(value);
          check(
            value.trim() !== "" && Number.isFinite(n) && n >= f.min && n <= f.max,
            `${f.label}请填 ${f.min} 至 ${f.max} 之间的数。`,
          );
        }
        if (f.type === "select") check(f.options.includes(value), `请从「${f.label}」的选项中选择。`);
      }
      return run(values);
    } catch (error) {
      if (!(error instanceof InputIssue)) throw error;
      return { result: error.message, steps: [], cells: [], active: [], invalid: true };
    }
  };
  return entry;
}

export function integer(value, label = "数值") {
  const n = Number(value);
  check(String(value).trim() !== "" && Number.isSafeInteger(n), `${label}需要一个整数。`);
  return n;
}

export function list(value, max = 24) {
  const text = String(value ?? "").trim();
  if (!text) return [];
  const values = text.split(/[,，、\n]/u).map((v) => v.trim());
  check(values.length <= max, `这次最多展示 ${max} 项。`);
  check(
    values.every((v) => v.length > 0 && v.length <= 80),
    "请用逗号分隔各项，每项 1 至 80 个字符。",
  );
  return values;
}

export function decimals(value, max = 16) {
  return list(value, max).map((token) => {
    const n = Number(token);
    check(Number.isFinite(n), `请将「${token}」换成有限数。`);
    return n;
  });
}

export const bracket = (values) => "[" + values.join(", ") + "]";
export const simple = (value) => String(Number(Number(value).toPrecision(12)));
export const step = (label, first, last, cells = [], active = [], extra = {}) => ({
  label,
  lines: [first, last],
  cells: cells.map(String),
  active: [...active],
  ...extra,
});
export function output(result, steps, cells = steps.at(-1)?.cells ?? [], extra = {}) {
  return { result: String(result), steps, cells: cells.map(String), active: [], ...extra };
}
