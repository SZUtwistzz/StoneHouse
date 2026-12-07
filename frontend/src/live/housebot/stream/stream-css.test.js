import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// jsdom does not lay out CSS, so the iPhone rules are held here: every stream control reaches 44pt on a phone,
// nothing is revealed only on hover, motion stays behind prefers-reduced-motion, and colours come from tokens.
const css = readFileSync('src/live/housebot/stream/stream.css', 'utf8');

function block(at) {
  const start = css.indexOf(at);
  expect(start, `${at} block`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(start, i + 1);
  }
  throw new Error(`unclosed ${at}`);
}

describe('stream.css', () => {
  it('gives every tappable stream control a 44pt target on iPhone', () => {
    const phone = block('@media (max-width: 899px)');
    for (const selector of ['.hb-pill.is-action', '.hb-confirm-skip.btn', '.hb-confirm-actions .btn', '.hb-jump', '.hb-reply-bar-quote', 'button.hb-quote', '.hb-queue-item', '.hb-queue-resume', '.hb-queue-more']) {
      const rule = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{[^}]*min-height:\\s*44px`);
      expect(phone, selector).toMatch(rule);
    }
  });

  it('never hides a control until hover, which a phone cannot do', () => {
    // The only `opacity: 0` allowed is the arrival frame inside @starting-style.
    const resting = css.replace(block('@media (prefers-reduced-motion: no-preference)'), '');
    expect(resting).not.toMatch(/opacity:\s*0\s*;|visibility:\s*hidden/);
    expect(resting).not.toMatch(/:hover[^{]*\{[^}]*(opacity|display|visibility)\s*:/);
  });

  it('only animates when the owner allows motion, and writes no keyframes of its own', () => {
    expect(css).not.toMatch(/@keyframes/);
    const motion = block('@media (prefers-reduced-motion: no-preference)');
    expect(motion).toMatch(/@starting-style/);
    const outside = css.replace(motion, '');
    expect(outside).not.toMatch(/@starting-style/);
  });

  it('uses design tokens instead of raw colours, and no orange', () => {
    expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    expect(css).not.toMatch(/--accent\)|--btn-send/);
  });
});
