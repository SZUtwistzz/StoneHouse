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

// DeepSeek DSML and raw XML tool-call markup that must never leak into user-visible text.
const dsmlBlock =
  /<\s*[\|｜\s]*DSML[\|｜\s]*(?:function_)?calls?\s*>[\s\S]*?(?:<\/\s*[\|｜\s]*DSML[\|｜\s]*(?:function_)?calls?\s*>|$)|<\s*[\|｜\s]*DSML[\|｜\s]*invoke\b[\s\S]*?(?:<\/\s*[\|｜\s]*DSML[\|｜\s]*invoke\s*>|$)|<\s*(?:function_calls|tool_call)\s*>[\s\S]*?(?:<\/\s*(?:function_calls|tool_call)\s*>|$)/gi;
const dsmlTag = /<\/?\s*[\|｜\s]*DSML[\|｜\s]*[a-z_]+(?:\s[^>]*)?>/gi;
const dsmlStart = /<\s*(?:[\|｜\s]*DSML|(?:function_calls|tool_call)\b)/i;
const dsmlPrefixTail = /<\s*(?:[\|｜\s]{0,6}(?:D(?:S(?:M(?:L)?)?)?)?|f(?:u(?:n(?:c(?:t(?:i(?:o(?:n(?:_(?:c(?:a(?:l(?:l(?:s)?)?)?)?)?)?)?)?)?)?)?)?)?|t(?:o(?:o(?:l(?:_(?:c(?:a(?:l(?:l)?)?)?)?)?)?)?)?)$/i;

export function hasLeakedToolMarkup(text: string): boolean {
  return dsmlStart.test(text);
}

export function stripLeakedToolMarkup(text: string): string {
  if (!dsmlStart.test(text)) return text;
  return text.replace(dsmlBlock, '').replace(dsmlTag, '').replace(/\n{3,}/g, '\n\n').trim();
}

// Hold ambiguous suffixes until a full provider message can be redacted. In particular a
// token split by the provider, a signed URL, DSML markup or a multiline key must never flash in the UI.
const streamMarker = /-----BEGIN|https?:|otpauth:|sk[-_]|gh[pousr]_|github_pat_|glpat-|ya29\.|AIza|xox[baprs]-|shi_|she_|AKIA|ASIA|\bBearer\b|\beyJ|password|passwd|client\b|secret|credentials?|api(?:[_ -]?key|\b)|access\b|refresh\b|token|session|cookie|authorization|verification|security\b|one\b|\b(?:totp|otp)\b|密钥|密码|口令|一次性|短信码|校验码|验证码|动态码/i;
const hanLabels = ['密钥', '密码', '口令', '一次性', '短信码', '校验码', '验证码', '动态码'];
const codeSuffixes = ['your', 'the'].flatMap(owner => ['verification', 'security', 'one-time', 'one time']
  .map(label => 'is ' + owner + ' ' + label + ' code'));

export function safeStreamingPrefix(text: string): string {
  const marker = text.search(streamMarker);
  const markup = text.search(dsmlStart);
  const partial = text.match(/[A-Za-z\d_./:-]+$/)?.[0].length ?? 0;
  const markupTail = dsmlPrefixTail.exec(text)?.[0].length ?? 0;
  let end = Math.min(
    marker < 0 ? text.length : marker,
    markup < 0 ? text.length : markup,
    text.length - partial,
    text.length - markupTail,
  );
  for (const number of text.matchAll(/\b\d{4,8}(?!\d)/g)) {
    const tail = text.slice(number.index + number[0].length);
    const suffix = /^\s{0,8}(.*)$/s.exec(tail)?.[1]?.toLowerCase();
    if (suffix !== undefined && codeSuffixes.some(label => label.startsWith(suffix) || suffix.startsWith(label))) end = Math.min(end, number.index);
  }
  for (const label of hanLabels) {
    for (let i = 1; i < label.length; i++) {
      if (text.endsWith(label.slice(0, i))) end = Math.min(end, text.length - i);
    }
  }
  if (end && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
  return redactSecrets(text.slice(0, end));
}
