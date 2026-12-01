// Patterns start with a literal marker and consume the matched value once. No database lookups.
const header = /\b(?:set-cookie|cookie|authorization|proxy-authorization)\s{0,8}:\s{0,8}[^\r\n]+/gi;
const field =
  /(?:password|passwd|client[_ -]?secret|secret[_ -]?access[_ -]?key|secret|credentials?[_ -]?key|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|token|session[_-]?(?:id|key)|密钥|密码|口令)\s{0,4}["']?\s{0,8}(?:[:=：]|为|是)\s{0,8}(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"',;}，。；]+)/gi;
const otp =
  /(?:一次性(?:密码|口令)|短信码|校验码|验证码|动态码|verification code|security code|one[- ]time (?:code|password)|\b(?:totp|otp)\b)\s{0,8}(?:is|为|是)?\s{0,4}[:=：]?\s{0,8}["']?\d{4,8}(?!\d)|\b\d{4,8}(?=\s{1,8}is (?:your|the) (?:verification|security|one[- ]time) code)/gi;
const token =
  /(?:\b(?:sk[-_]|gh[pousr]_|github_pat_|glpat-|ya29\.|AIza|xox[baprs]-|shi_|she_|AKIA|ASIA)[a-z\d_-]{8,}|\bBearer[ \t]+[\w.+/=-]+|\beyJ[\w-]+\.eyJ[\w-]+\.[\w-]+|otpauth:\/\/[^\s"'<>]+|https?:\/\/[^\s\/@:]+:[^\s\/@]+@)/gi;
const marker = '[REDACTED]';
const sensitiveParam =
  /^(?:access[_-]?token|refresh[_-]?token|oauth[_-]?token|auth(?:orization)?|token|password|passwd|secret|session(?:id)?|api[_-]?key|key|code|sig(?:nature)?|x-(?:amz|goog)-(?:signature|credential|security-token))$/i;

export function credentialUrl(url: URL): boolean {
  return !!url.username || !!url.password || [...url.searchParams.keys()].some((key) => sensitiveParam.test(key));
}

export function redactSecrets(text: string): string {
  // Consume PEM blocks linearly even for repeated unterminated BEGIN markers.
  const start = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/g;
  let at = 0;
  let result = '';
  for (let match = start.exec(text); match; match = start.exec(text)) {
    result += text.slice(at, match.index) + marker;
    const end = match[0].replace('BEGIN', 'END');
    const pos = text.indexOf(end, start.lastIndex);
    at = pos < 0 ? text.length : pos + end.length;
    start.lastIndex = at;
  }
  const cleanUrls = (result + text.slice(at)).replace(/https?:\/\/[^\s"'<>「」『』，。；]+/gi, (raw) => {
    try {
      return credentialUrl(new URL(raw)) ? marker : raw;
    } catch {
      return raw;
    }
  });
  return cleanUrls.replace(header, marker).replace(otp, marker).replace(field, marker).replace(token, marker);
}

export function redactValues<T>(value: T): T {
  if (typeof value === 'string') return redactSecrets(value) as T;
  if (Array.isArray(value)) return value.map(redactValues) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      /^(?:password|passwd|secret|cookie|authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|otp|totp)$/i.test(
        k,
      )
        ? marker
        : redactValues(v),
    ]),
  ) as T;
}
