import type { DreamDomain, DreamRecord } from './dream-evidence.js';

type Seen = { id: string; domain: DreamDomain; key: string; digest: string };
type Posting = { count: number; sources: Map<DreamDomain, Seen> };

// The index lasts one run. It stores only local pointers and redacted terms. Even a selected
// pointer must be reopened under the current grant before its source can enter another batch.
export function crossBatchLinks() {
  const index = new Map<string, Posting>();
  function terms(record: DreamRecord) {
    const words = new Set<string>();
    for (const [token] of record.excerpt.toLowerCase().matchAll(/[a-z][a-z0-9_-]{3,}|[\p{Script=Han}]{3,}/gu)) {
      if (/^[a-z]/.test(token)) words.add(token);
      else for (let i = 0; i <= token.length - 3; i++) words.add(token.slice(i, i + 3));
      if (words.size >= 100) break;
    }
    return words;
  }
  return (fresh: DreamRecord[], already: Set<string>) => {
    const scored = new Map<Seen, number>();
    const inputs = fresh.map((record) => ({ record, terms: terms(record) }));
    for (const input of inputs) {
      const pairs = new Map<Seen, number>();
      for (const term of input.terms) {
        const posting = index.get(term);
        if (!posting) continue;
        for (const prior of posting.sources.values()) {
          if (prior.domain === input.record.domain || already.has(prior.id)) continue;
          // Shared rare terms are more informative than boilerplate repeated on every page.
          const weight = (/^[a-z]/.test(term) ? 2 : 1) / posting.count;
          pairs.set(prior, (pairs.get(prior) ?? 0) + weight);
        }
      }
      for (const [prior, score] of pairs) scored.set(prior, Math.max(scored.get(prior) ?? 0, score));
    }
    for (const { record, terms } of inputs) {
      const seen = { id: record.id, domain: record.domain, key: record.pointer.key, digest: record.pointer.digest };
      for (const term of terms) {
        let posting = index.get(term);
        if (!posting) {
          posting = { count: 0, sources: new Map() };
          index.set(term, posting);
        }
        posting.count++;
        posting.sources.set(record.domain, seen);
      }
    }
    return [...scored]
      .filter(([, score]) => score >= 0.75)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([source]) => source);
  };
}
