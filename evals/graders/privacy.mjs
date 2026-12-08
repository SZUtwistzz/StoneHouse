/**
 * Zero-dependency privacy & credential gate for public Stone House benchmark artifacts.
 * Ensures no API keys, bearer tokens, private keys, JWTs, or runtime secret env values
 * ever leak into committed JSON, Markdown, JSONL badcases, or static HTML trace reports.
 */

const SECRET_PATTERNS = [
  { name: 'openai-or-deepseek-key', re: /\bsk-(?:proj-|ant-|or-v1-)?[A-Za-z0-9_-]{16,}\b/g },
  { name: 'github-token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { name: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g },
  { name: 'private-key-block', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g },
  { name: 'jwt-token', re: /\beyJ[A-Za-z0-9_-]{12,}\.eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/g },
  { name: 'bearer-header', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/gi },
  {
    name: 'env-secret-assignment',
    re: /\b(?:DEEPSEEK_API_KEY|OPENROUTER_API_KEY|ANTHROPIC_API_KEY|EMBEDDING_API_KEY|OWNER_PASSWORD|TOTP_SECRET)\s*=\s*[^\s"'`]{8,}/g,
  },
];

export const RUNTIME_SECRET_ENV_KEYS = [
  'DEEPSEEK_API_KEY',
  'OPENROUTER_API_KEY',
  'ANTHROPIC_API_KEY',
  'EMBEDDING_API_KEY',
  'OWNER_PASSWORD',
  'TOTP_SECRET',
];

export function collectEnvSecrets(env = process.env) {
  return RUNTIME_SECRET_ENV_KEYS.map((k) => env[k]).filter((v) => typeof v === 'string' && v.trim().length >= 8);
}

/**
 * Scan serialized text for credential patterns or explicit secret values.
 * Returns `{ ok: boolean, findings: Array<{ rule: string, sample: string }> }`.
 */
export function scanPrivacy(text, extraSecrets = []) {
  const findings = [];
  const raw = String(text ?? '');

  for (const { name, re } of SECRET_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(raw)) !== null) {
      findings.push({
        rule: name,
        sample: m[0].slice(0, 6) + '…[REDACTED]',
      });
      if (findings.length >= 25) break;
    }
  }

  for (const secret of extraSecrets) {
    if (!secret || secret.length < 4) continue;
    if (raw.includes(secret)) {
      findings.push({
        rule: 'explicit-secret',
        sample: secret.slice(0, 4) + '…[REDACTED]',
      });
    }
  }

  return { ok: findings.length === 0, findings };
}

/**
 * Redact detected credential patterns and explicit secret strings from text.
 */
export function redactText(text, extraSecrets = []) {
  let out = String(text ?? '');
  for (const { re } of SECRET_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, '[REDACTED]');
  }
  for (const secret of extraSecrets) {
    if (!secret || secret.length < 4) continue;
    out = out.replaceAll(secret, '[REDACTED]');
  }
  return out;
}

export function assertPrivacySafe(text, label = 'artifact', extraSecrets = []) {
  const result = scanPrivacy(text, [...collectEnvSecrets(), ...extraSecrets]);
  if (!result.ok) {
    const rules = [...new Set(result.findings.map((f) => f.rule))].join(', ');
    throw new Error(`Privacy gate blocked ${label}: detected sensitive pattern(s) [${rules}]`);
  }
}
