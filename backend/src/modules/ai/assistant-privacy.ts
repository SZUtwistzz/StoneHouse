export { protectedText as protectedAssistantText } from '../personal-agent/pi-guard.js';

// Compare only the evidence actually read, in memory. A retained conclusion is
// intentionally shorter than the reply and must not reproduce source passages.
export function independentConclusion(value: string, evidence: unknown[]): string | undefined {
  const summary = value.trim();
  if (!summary || summary.length > 320) return;
  const normalized = (v: string) => v.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
  const s = normalized(summary);
  if (!s) return;
  const phrases = new Set<string>();
  for (let i = 0; i + 6 <= s.length; i++) phrases.add(s.slice(i, i + 6));
  function overlaps(data: unknown): boolean {
    if (Array.isArray(data)) return data.some(overlaps);
    if (data && typeof data === 'object') return Object.values(data).some(overlaps);
    if (typeof data !== 'string') return false;
    const t = normalized(data);
    if (t.length < 6) return t.length > 0 && s.includes(t);
    for (let i = 0; i + 6 <= t.length; i++) if (phrases.has(t.slice(i, i + 6))) return true;
    return false;
  }
  return evidence.some(overlaps) ? undefined : summary;
}
