export const field = (key, label, value, type = "text") => ({ key, label, value: String(value), type });
export const number = (key, label, value, min, max) => ({
  ...field(key, label, value, "number"),
  min,
  max,
});
export const choice = (key, label, value, options) => ({
  ...field(key, label, value, "select"),
  options,
});
export const source = (label, path, start, end, revision) => ({
  label,
  path,
  start,
  end,
  ...(revision && { revision }),
});
export const site = (label, url) => ({ label, url });

export function step(first, last, label, cells, active) {
  return {
    label,
    lines: [first, last],
    ...(cells && { cells: cells.map(String) }),
    ...(active && { active: [...active] }),
  };
}

export function output(result, steps, cells, columns) {
  return {
    result: String(result),
    steps,
    ...(cells && { cells: cells.map(String) }),
    ...(columns && { columns }),
  };
}

export function task(id, title, status, location, summary, fields = [], simulate, extra = {}) {
  const [path, start, end] = location;
  const record = { id, title, status, path, start, end, summary, fields, ...extra };
  if (simulate) {
    record.run = (values) => {
      try {
        return simulate(values);
      } catch (error) {
        if (!(error instanceof InputError)) throw error;
        return { ...output(error.message, [step(start, start, error.message)]), invalid: true };
      }
    };
  }
  return record;
}

export class InputError extends Error {}

export function otherSource(path, first, last, label, cells, active) {
  return { ...step(first, last, label, cells, active), path, sourceLabel: "查看当前源码" };
}

export function integer(value, min = -2147483648, max = 2147483647) {
  const text = String(value).trim();
  if (!/^[+-]?\d+$/.test(text) || Number(text) < min || Number(text) > max) {
    throw new InputError("请输入 " + min + " 到 " + max + " 之间的整数。");
  }
  return Number(text);
}

export function tokens(value, max = 32) {
  const trimmed = String(value).trim();
  const list = trimmed ? trimmed.split(/[\s,，、]+/u).filter(Boolean) : [];
  if (list.length > max) throw new InputError("这个示例最多展开 " + max + " 项。");
  return list;
}

export function integers(value, max = 32) {
  return tokens(value, max).map((word) => integer(word));
}

export function shortText(value, max = 48) {
  const s = String(value);
  if (s.length > max) throw new InputError("这个示例最多展开 " + max + " 个 UTF-16 码元。");
  return s;
}

export function mapCells(map) {
  return [...map].map(([key, value]) => key + " → " + value);
}

export function javaHash(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (31 * hash + text.charCodeAt(i)) | 0;
  return hash;
}

/** java.util.Random's 48-bit generator. nextInt(bound) includes Java's rejection step. */
export function javaRandom(value) {
  const mul = 0x5deece66dn;
  const mask = (1n << 48n) - 1n;
  let seed = (BigInt(value) ^ mul) & mask;
  const next = (bits) => {
    seed = (seed * mul + 11n) & mask;
    return Number(seed >> BigInt(48 - bits));
  };
  return (bound) => {
    if (bound === undefined) return next(32) | 0;
    if ((bound & (bound - 1)) === 0) return Math.floor((bound * next(31)) / 2147483648);
    let bits, candidate;
    do {
      bits = next(31);
      candidate = bits % bound;
    } while (((bits - candidate + bound - 1) | 0) < 0);
    return candidate;
  };
}
