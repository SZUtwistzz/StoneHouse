const basePaths = {
  hw02: "hw/hw02-fc1e0cc1d9607fcd962a3a175af50798/hw02/hw02.py",
  hw07: "hw/hw07/hw07.scm",
  hog: "project/hog-247bb4344c51ce4e87ef4a43738f291d/hog/hog.py",
  cats: "project/cats/cats.py",
  ants: "project/ants/ants.py",
};

export function sourcePath(key) {
  return basePaths[key] || `${key.startsWith("hw") ? "hw" : "lab"}/${key}/${key}.py`;
}

export class InputError extends Error {}

export function requireInput(condition, message) {
  if (!condition) throw new InputError(message);
}

export function number(key, label, value, min = -10000, max = 10000, decimal = false) {
  return {
    key,
    label,
    value: String(value),
    type: "number",
    min,
    max,
    parse(raw) {
      const n = Number(raw);
      requireInput(
        String(raw).trim() !== "" &&
          Number.isFinite(n) &&
          (decimal || Number.isSafeInteger(n)) &&
          n >= min &&
          n <= max,
        `${label}须为 ${min} 至 ${max} 的${decimal ? "数" : "整数"}。`,
      );
      return n;
    },
  };
}

export function text(key, label, value, max = 180, multiline = false) {
  return {
    key,
    label,
    value,
    type: multiline ? "textarea" : "text",
    parse(raw) {
      requireInput(
        typeof raw === "string" && raw.length <= max * 2 && [...raw].length <= max,
        `${label}最多可填 ${max} 个字符。`,
      );
      return raw;
    },
  };
}

export function select(key, label, options, value = options[0]) {
  return {
    key,
    label,
    options,
    value,
    type: "select",
    parse(raw) {
      requireInput(options.includes(raw), `请选择${label}。`);
      return raw;
    },
  };
}

export function wholeList(raw, limit = 32, min = -10000, max = 10000) {
  requireInput(typeof raw === "string" && raw.length <= 1200, "列表输入最多可填 1200 个字符。");
  const parts = raw.trim() ? raw.trim().split(/[\s,，、]+/u) : [];
  requireInput(parts.length <= limit, `列表最多可填 ${limit} 项。`);
  return parts.map((value) => {
    const n = Number(value);
    requireInput(
      /^[+-]?\d+$/u.test(value) && Number.isSafeInteger(n) && n >= min && n <= max,
      `列表每项须为 ${min} 至 ${max} 的整数。`,
    );
    return n;
  });
}

export function listField(key, label, value, limit = 32, min = -10000, max = 10000) {
  return { ...text(key, label, value, 480), parse: (raw) => wholeList(raw, limit, min, max) };
}

export function structured(key, label, value) {
  return {
    ...text(key, label, value, 900, true),
    parse(raw) {
      requireInput(typeof raw === "string" && raw.length <= 900, "请把 JSON 控制在 900 个字符以内。");
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new InputError("请输入有效的 JSON 数组，例如 [1, [2], [3]]。");
      }
      requireInput(Array.isArray(parsed), "最外层须为 JSON 数组。");
      let count = 0;
      function visit(item, depth) {
        requireInput(++count <= 100 && depth <= 12, "数组最多可含 100 项，嵌套最多 12 层。");
        if (Array.isArray(item)) item.forEach((child) => visit(child, depth + 1));
        else
          requireInput(
            typeof item === "number" && Number.isFinite(item) && Math.abs(item) <= 1000000,
            "数组中的数值须在 ±1,000,000 以内。",
          );
      }
      visit(parsed, 0);
      return parsed;
    },
  };
}

export function words(raw) {
  return raw.match(/[^\p{White_Space}\u001c-\u001f]+/gu) || [];
}

export function py(value) {
  if (Array.isArray(value)) return `[${value.map(py).join(", ")}]`;
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "string") return `'${value.replace(/\\/gu, "\\\\").replace(/'/gu, "\\'")}'`;
  if (value === null) return "None";
  return String(value);
}

export function printed(value) {
  return typeof value === "string" ? value : py(value);
}

export function step(label, first, last = first, cells = [], active = []) {
  return { label, lines: [first, last], cells: cells.map(printed), active };
}

export function output(value, steps, cells, active, extra) {
  const tail = steps.at(-1);
  return {
    result: printed(value),
    steps,
    cells: (cells || tail?.cells || []).map(printed),
    active: active || tail?.active || [],
    ...extra,
  };
}

export function exercise(key, id, title, summary, start, end, fields, evaluate, extras = {}) {
  const { status = "ready", path = sourcePath(key), action = "运行" } = extras;
  const item = {
    id,
    title,
    summary,
    status,
    path,
    start,
    end,
    fields: fields.map(({ parse, ...field }) => field),
    action,
  };
  if (evaluate) {
    item.run = (input = {}) => {
      try {
        const values = Object.fromEntries(
          fields.map((field) => [field.key, field.parse(input[field.key] ?? field.value)]),
        );
        return evaluate(values);
      } catch (error) {
        if (!(error instanceof InputError)) throw error;
        return {
          result: `输入有误 · ${error.message}`,
          steps: [],
          cells: [],
          active: [],
          invalid: true,
        };
      }
    };
  }
  return item;
}

export const fnNames = ["平方", "加一", "恒等", "乘二", "乘三"];

export function applyFn(name, n) {
  const one = typeof n === "bigint" ? 1n : 1;
  let result;
  switch (name) {
    case "平方":
      result = n * n;
      break;
    case "加一":
      result = n + one;
      break;
    case "恒等":
      result = n;
      break;
    case "乘二":
      result = n + n;
      break;
    case "乘三":
      result = n + n + n;
      break;
    default:
      throw new InputError("请选择列表中的函数。");
  }
  requireInput(
    typeof result === "bigint"
      ? result.toString().length <= 160
      : Number.isFinite(result) && Math.abs(result) <= Number.MAX_SAFE_INTEGER,
    "当前函数组合产生了过大的数值，请减小初值或循环次数。",
  );
  return result;
}

export function func(key, label, value = "平方", options = fnNames) {
  return select(key, label, options, value);
}

export function assertTree(t) {
  const valid = (node) =>
    Array.isArray(node) && node.length > 0 && typeof node[0] === "number" && node.slice(1).every(valid);
  requireInput(valid(t), "树的写法为 [根值, 子树, …]，叶节点写成 [数值]。");
}

export function linkRepr(items) {
  return (
    items.reduceRight(
      (rest, x) => `Link(${Array.isArray(x) ? linkRepr(x) : py(x)}${rest ? ", " + rest : ""})`,
      "",
    ) || "()"
  );
}

export function floatText(n) {
  if (!Number.isFinite(n)) return n === Infinity ? "inf" : n === -Infinity ? "-inf" : "nan";
  return Number.isInteger(n) ? `${n}.0` : String(n);
}
