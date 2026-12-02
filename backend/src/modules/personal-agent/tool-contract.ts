/** Deterministic helpers shared by every model tool: bounded receipts, safe schema feedback and read accounting. */
import { z } from 'zod';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Shrink a JSON value until it fits, dropping whole list items and reporting how many were left out. */
export function fitJson(value: unknown, limit: number): unknown {
  let size = JSON.stringify(value)?.length ?? 0;
  if (size <= limit) return value;
  let root = JSON.parse(JSON.stringify(value)) as Json;
  if (Array.isArray(root)) root = { items: root };
  while (size > limit) {
    let best: { owner: Record<string, Json>; key: string; size: number } | undefined;
    const visit = (node: Json) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) return node.forEach(visit);
      for (const [key, child] of Object.entries(node)) {
        const weight = JSON.stringify(child).length;
        if (((Array.isArray(child) && child.length > 1) || (typeof child === 'string' && child.length > 200)) &&
          (!best || weight > best.size)) best = { owner: node, key, size: weight };
        visit(child);
      }
    };
    visit(root);
    if (!best) break;
    const { owner, key } = best;
    const target = owner[key]!;
    if (typeof target === 'string') {
      const keep = Math.max(120, target.length - (size - limit) - 40);
      owner[key] = target.slice(0, keep >= target.length ? target.length - 1 : keep).replace(/[\uD800-\uDBFF]$/, '');
      owner[key + 'Truncated'] = true;
    } else {
      const list = target as Json[];
      const drop = Math.max(1, Math.min(list.length - 1, Math.ceil(((size - limit) * list.length) / best.size / 2)));
      owner[key + 'Omitted'] = Number(owner[key + 'Omitted'] ?? 0) + drop;
      owner[key] = list.slice(0, -drop);
    }
    size = JSON.stringify(root).length;
  }
  return size <= limit ? root : { omitted: true };
}

type Schema = {
  properties?: Record<string, Schema>; items?: Schema; anyOf?: Schema[]; oneOf?: Schema[]; const?: unknown;
  type?: string | string[]; $ref?: string; $defs?: Record<string, Schema>;
};
/** Replace shared definitions by their own schema, so every walk below sees one plain tree. */
function inline(schema: Schema, defs = schema.$defs ?? {}): Schema {
  const target = schema.$ref ? defs[schema.$ref.replace('#/$defs/', '')] : undefined;
  if (target) return inline(target, defs);
  const each = (list?: Schema[]) => list?.map(s => inline(s, defs));
  return {
    ...schema,
    ...(schema.properties && { properties: Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, inline(v, defs)])) }),
    ...(schema.items && { items: inline(schema.items, defs) }),
    ...(schema.anyOf && { anyOf: each(schema.anyOf) }),
    ...(schema.oneOf && { oneOf: each(schema.oneOf) }),
  };
}
const variants = (schema: Schema): Schema[] | undefined =>
  (schema.oneOf ?? schema.anyOf)?.flatMap(option => variants(option) ?? [option]);
function variantFor(value: unknown, options: Schema[]) {
  const typed = options.filter(o => o.properties && Object.values(o.properties).some(p => p.const !== undefined));
  if (typed.length) return typed.find(o => value && typeof value === 'object' &&
    Object.entries(o.properties!).every(([k, p]) => p.const === undefined || (value as Record<string, unknown>)[k] === p.const));
  return options.find(o => typeMatches(value, o));
}
function typeMatches(value: unknown, schema: Schema) {
  const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'number' ? 'number' : typeof value;
  const types = schema.type === undefined ? [] : [schema.type].flat();
  if (!types.length) return schema.const === undefined || schema.const === value;
  return types.includes(actual) || (actual === 'number' && types.includes('integer'));
}
/** Keep only what the declared schema names. Open records and unknown keys never survive. */
export function projectArguments(value: unknown, schema: Schema): unknown {
  return project(value, inline(schema));
}
function project(value: unknown, schema: Schema): unknown {
  const options = variants(schema);
  if (options) {
    const chosen = variantFor(value, options);
    return chosen && project(value, chosen);
  }
  if (!typeMatches(value, schema)) return undefined;
  if (Array.isArray(value)) return schema.items ? value.flatMap(v => project(v, schema.items!) ?? []) : undefined;
  if (value && typeof value === 'object') {
    if (!schema.properties) return undefined;
    return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => {
      const declared = Object.hasOwn(schema.properties!, key) ? schema.properties![key] : undefined;
      const kept = declared && project(child, declared);
      return kept === undefined ? [] : [[key, kept]];
    }));
  }
  return value;
}
function declaredNames(schema: Schema, names = new Set<string>()) {
  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    names.add(key);
    declaredNames(child, names);
  }
  for (const child of [schema.items, ...(variants(schema) ?? [])]) if (child) declaredNames(child, names);
  return names;
}
const sizes: Record<string, string> = { too_big: '超出上限', too_small: '低于下限' };
/** Field path, reason and declared limits. The submitted value and undeclared key names are never repeated. */
export function schemaFeedback(error: z.ZodError, schema: Schema): string {
  const names = declaredNames(inline(schema));
  const lines: string[] = [];
  const visit = (issues: readonly z.core.$ZodIssue[], base: PropertyKey[]) => {
    for (const issue of issues) {
      if (lines.length >= 4) return;
      const path = [...base, ...issue.path];
      if (issue.code === 'invalid_union' && issue.errors.some(e => e.length)) {
        visit([...issue.errors].filter(e => e.length).sort((a, b) => a.length - b.length)[0]!, path);
        continue;
      }
      const where = path.map(p => typeof p === 'number' ? p : names.has(String(p)) ? String(p) : '?').join('.');
      const detail = issue.code === 'unrecognized_keys' ? '含未声明的字段'
        : issue.code === 'invalid_type' ? '应为 ' + issue.expected
        : issue.code === 'too_big' ? sizes.too_big + ' ' + issue.maximum
        : issue.code === 'too_small' ? sizes.too_small + ' ' + issue.minimum
        : issue.code === 'invalid_value' ? '只能取 ' + issue.values.map(String).join('、')
        : issue.code === 'invalid_union' ? '不在可选种类内' : '格式不符合声明';
      const line = (where || 'decision') + ' ' + detail;
      if (!lines.includes(line)) lines.push(line);
    }
  };
  visit(error.issues, []);
  return lines.join('；');
}

/**
 * Counts which tool rounds moved the turn forward. A round made only of repeated reads or links that cannot be
 * opened does not spend the exploration allowance, yet two such rounds in a row end the exploration.
 */
export class ReadLedger {
  readonly #seen = new Set<string>();
  #advanced = false;
  #calls = 0;
  #stalledInRow = 0;
  #stalls = 0;
  #spent = 0;
  constructor(readonly limit: number, readonly freeStalls = 2) {}
  /** Record a successful read and say whether this exact read already succeeded in the turn. */
  repeated(name: string, args: unknown) {
    const id = key(name, args);
    const known = this.#seen.has(id);
    this.#seen.add(id);
    return known;
  }
  note(advanced: boolean) {
    this.#calls++;
    this.#advanced ||= advanced;
  }
  /** Close a round and say whether exploration must end. */
  endRound(): boolean {
    if (this.#calls && !this.#advanced) {
      this.#stalledInRow++;
      if (++this.#stalls > this.freeStalls) this.#spent++;
    } else {
      this.#stalledInRow = 0;
      this.#spent++;
    }
    this.#advanced = false;
    this.#calls = 0;
    return this.#stalledInRow >= 2 || this.#spent >= this.limit;
  }
}
function key(name: string, args: unknown) {
  const sorted = args && typeof args === 'object' ? Object.entries(args).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)) : args;
  return name + JSON.stringify(sorted);
}
