/**
 * Keeps the words of third parties out of the reasoning shown to or stored for the owner.
 *
 * Provenance decides, never wording or punctuation: the text of received mail, received messages and public pages is
 * untrusted. Any run of WINDOW units shared with it, and any distinctive identifier taken from it, is replaced. Text
 * the owner wrote this turn and the workbench's own records are trusted and stay readable.
 *
 * Limits: a paraphrase, a translation, an encoding, or a quote shorter than WINDOW units without a distinctive
 * identifier is not recognised. Only text read in the same turn is covered. The reply itself is outside this guard.
 */
const WINDOW = 6;
export const HIDDEN = '（来件原句略）';
const REDACTED = '[REDACTED]';

type Unit = { text: string; start: number; end: number; run: number };

/** Han characters count one by one, other scripts by word. A redaction marker ends a run. */
function units(text: string): Unit[] {
  const out: Unit[] = [];
  let run = 0;
  for (const m of text.matchAll(/\[REDACTED\]|\p{Script=Han}|[\p{L}\p{N}][\p{L}\p{N}\p{M}_-]*/gu)) {
    if (m[0] === REDACTED) {
      run++;
      continue;
    }
    // A word may mix scripts without a space. Split it so a quote inside it still lines up.
    for (const part of m[0].matchAll(/\p{Script=Han}|[^\p{Script=Han}]+/gu)) {
      const start = m.index + part.index;
      out.push({ text: part[0].normalize('NFKC').toLowerCase(), start, end: start + part[0].length, run });
    }
  }
  return out;
}
const isNumber = (text: string) => /^\p{N}+$/u.test(text);
function grams(list: Unit[], visit: (key: string, at: number) => void) {
  for (let i = 0; i + WINDOW <= list.length; i++) {
    const slice = list.slice(i, i + WINDOW);
    if (slice[0]!.run !== slice.at(-1)!.run || slice.every((u) => isNumber(u.text))) continue;
    visit(slice.map((u) => u.text).join('\u0001'), i);
  }
}
/** An identifier rather than a word: mixed letters and digits, inner capitals, all capitals, joined parts, or very long. */
function distinctive(raw: string) {
  if (/\p{Script=Han}/u.test(raw)) return false;
  if (/\p{L}/u.test(raw) && /\p{N}/u.test(raw)) return raw.length >= 4;
  if (/[_-]/.test(raw) || /^[^\p{Ll}]+$/u.test(raw) || /\p{Ll}\p{Lu}/u.test(raw)) return raw.length >= 6 && /\p{L}/u.test(raw);
  return raw.length >= 14;
}

export class ThinkingGuard {
  readonly #untrusted = new Set<string>();
  readonly #tokens = new Set<string>();
  readonly #trusted = new Set<string>();
  readonly #trustedTokens = new Set<string>();

  get active() {
    return this.#untrusted.size > 0 || this.#tokens.size > 0;
  }
  trust(text: string) {
    const list = units(text);
    grams(list, (key) => this.#trusted.add(key));
    for (const u of list) this.#trustedTokens.add(u.text);
  }
  observe(text: string) {
    const list = units(text);
    grams(list, (key) => this.#untrusted.add(key));
    for (const u of list) if (distinctive(text.slice(u.start, u.end))) this.#tokens.add(u.text);
  }
  #hidden(list: Unit[]): boolean[] {
    const hit = list.map((u) => this.#tokens.has(u.text) && !this.#trustedTokens.has(u.text));
    grams(list, (key, at) => {
      if (this.#untrusted.has(key) && !this.#trusted.has(key)) hit.fill(true, at, at + WINDOW);
    });
    return hit;
  }
  #render(text: string, list: Unit[], hit: boolean[], end: number): string {
    let out = '', at = 0;
    for (let i = 0; i < list.length && list[i]!.start < end; i++) {
      if (!hit[i]) continue;
      out += text.slice(at, list[i]!.start) + HIDDEN;
      while (i + 1 < list.length && hit[i + 1] && list[i + 1]!.run === list[i]!.run && list[i + 1]!.start < end) i++;
      at = list[i]!.end;
    }
    return out + (at < end ? text.slice(at, end) : '');
  }
  mask(text: string): string {
    if (!this.active) return text;
    const list = units(text);
    return this.#render(text, list, this.#hidden(list), text.length);
  }
  /** The part of a growing text whose rendering can no longer change. It only ever extends. */
  settled(text: string): string {
    if (!this.active) return text;
    const list = units(text);
    const at = list.length - WINDOW;
    if (at < 1) return '';
    const hit = this.#hidden(list);
    // Punctuation after a hidden unit stays back until the next unit is known to be visible.
    return this.#render(text, list, hit, hit[at - 1] ? list[at - 1]!.end : list[at]!.start);
  }
}

/** Every string a record carries, apart from identifiers and links. */
export function recordTexts(value: unknown, key = ''): string[] {
  if (typeof value === 'string') return /^(?:id|href|url|.*Id|type|kind|domain|status|direction|bodyState)$/.test(key) ? [] : [value];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([k, v]) => recordTexts(v, Array.isArray(value) ? key : k));
}
