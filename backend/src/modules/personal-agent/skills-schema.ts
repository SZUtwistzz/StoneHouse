import { Ajv } from 'ajv';
import { z } from 'zod';
import { AppError } from '../../platform/errors.js';
import { redactSecrets, redactValues } from '../ai/redact-secrets.js';
import { credential } from './pi-guard.js';
import { Hash, MaterialId } from './materials-schema.js';

const slug = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/);
const jsonObject = z.record(z.string(), z.unknown());
export const SkillPromotionInput = z.strictObject({
  sourceRunId: MaterialId,
  slug,
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().min(1).max(500),
  paramsSchema: jsonObject.describe(
    '参数格式的根为 type: object，用 properties、required、additionalProperties 描述字段。支持有界嵌套的对象、数组、字符串、数字、整数、布尔与 null，以及枚举和长度或数值限制。禁止引用、正则与组合规则。',
  ),
});
export const SkillRunInput = z.strictObject({
  slug,
  params: jsonObject,
  inputIds: z.array(MaterialId).max(16),
});
export const PersonalSkill = SkillPromotionInput.extend({
  id: MaterialId,
  script: z.string(),
  engine: z.string(),
  version: z.int().positive(),
  verifiedInputSha256: Hash,
  verifiedOutputSha256: Hash,
  usageCount: z.int().nonnegative(),
  lastUsedAt: z.string().nullable(),
  disabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PersonalSkill = z.infer<typeof PersonalSkill>;
type JsonObject = Record<string, unknown>;

const invalidSchema = () => new AppError(422, 'SKILL_SCHEMA_INVALID', '参数格式超出个人技能支持的 JSON Schema 范围');
const invalidParams = () => new AppError(422, 'SKILL_PARAMS_INVALID', '参数与技能要求的格式不符');
const isObject = (v: unknown): v is JsonObject => v !== null && typeof v === 'object' && !Array.isArray(v);
const reserved = new Set(['__proto__', 'prototype', 'constructor']);
const keywords = new Map<string, string[]>([
  ['object', ['properties', 'required', 'additionalProperties', 'minProperties', 'maxProperties']],
  ['array', ['items', 'minItems', 'maxItems', 'uniqueItems']],
  ['string', ['minLength', 'maxLength']],
  ['number', ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf']],
  ['integer', ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf']],
  ['boolean', []],
  ['null', []],
]);
const common = ['type', 'description', 'title', 'enum', 'const'];

function checkJsonSize(value: unknown, schema: boolean) {
  const invalid = schema ? invalidSchema : invalidParams;
  const maxBytes = schema ? 8192 : 32768;
  let nodes = 0;
  function visit(v: unknown, depth: number) {
    if (++nodes > 2048 || depth > 12) throw invalid();
    if (typeof v === 'string') {
      if (v.length > maxBytes) throw invalid();
    } else if (Array.isArray(v)) {
      if (v.length > 256) throw invalid();
      for (const child of v) visit(child, depth + 1);
    } else if (isObject(v)) {
      if (![Object.prototype, null].includes(Object.getPrototypeOf(v))) throw invalid();
      const entries = Object.entries(v);
      if (entries.length > 128) throw invalid();
      for (const [key, child] of entries) {
        if (reserved.has(key) || key.length > 200) throw invalid();
        visit(child, depth + 1);
      }
    } else if (!(v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))) {
      throw invalid();
    }
  }
  visit(value, 0);
  if (Buffer.byteLength(JSON.stringify(value)) > maxBytes) throw invalid();
}

export function assertSkillTextSafe(text: string) {
  if (credential.test(text) || text !== redactSecrets(text))
    throw new AppError(422, 'SKILL_CREDENTIAL', '技能定义和运行参数不能包含凭据或验证码');
}

function assertSkillJsonSafe(value: unknown) {
  const text = JSON.stringify(value);
  assertSkillTextSafe(text);
  if (JSON.stringify(redactValues(value)) !== text)
    throw new AppError(422, 'SKILL_CREDENTIAL', '技能定义和运行参数不能包含凭据或验证码');
}

const ajv = new Ajv({
  strict: true,
  ownProperties: true,
  coerceTypes: false,
  useDefaults: false,
  removeAdditional: false,
  addUsedSchema: false,
});

/** A bounded keyword vocabulary excludes remote references, regular expressions and recursive composition. */
export function validateSkillParams(schema: JsonObject, params: JsonObject) {
  checkJsonSize(schema, true);
  checkJsonSize(params, false);
  assertSkillJsonSafe(schema);
  assertSkillJsonSafe(params);
  if (schema.type !== 'object') throw invalidSchema();
  let nodes = 0;
  function checkRule(rule: unknown, depth: number) {
    if (!isObject(rule) || typeof rule.type !== 'string' || ++nodes > 48 || depth > 5) throw invalidSchema();
    const typeKeys = keywords.get(rule.type);
    if (!typeKeys || Object.keys(rule).some((k) => !common.includes(k) && !typeKeys.includes(k))) throw invalidSchema();
    if (
      rule.enum !== undefined &&
      (!Array.isArray(rule.enum) ||
        !rule.enum.length ||
        rule.enum.length > 32 ||
        rule.enum.some((v) => v !== null && typeof v === 'object'))
    )
      throw invalidSchema();
    if (rule.const !== null && typeof rule.const === 'object') throw invalidSchema();
    if (rule.additionalProperties !== undefined && typeof rule.additionalProperties !== 'boolean')
      throw invalidSchema();
    if (rule.properties !== undefined) {
      if (!isObject(rule.properties) || Object.keys(rule.properties).length > 32) throw invalidSchema();
      for (const [key, child] of Object.entries(rule.properties)) {
        if (!key || key.length > 80) throw invalidSchema();
        checkRule(child, depth + 1);
      }
    }
    if (rule.type === 'array') checkRule(rule.items, depth + 1);
  }
  checkRule(schema, 0);
  let valid: boolean;
  try {
    valid = ajv.compile(schema)(params) === true;
  } catch {
    throw invalidSchema();
  } finally {
    // Definitions are owner-provided. A long-lived worker must not cache every past schema.
    ajv.removeSchema(schema);
  }
  if (!valid) throw invalidParams();
}
