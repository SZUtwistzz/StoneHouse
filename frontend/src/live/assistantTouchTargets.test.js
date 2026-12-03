import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const phone = css => css.split('@media (max-width: 899px)').slice(1).join('\n');

it('keeps phone touch targets at 44px for the process line and the jump button, and stills motion on request', () => {
  const trace = readFileSync('src/live/AssistantActivityTrace.css', 'utf8');
  const assistant = readFileSync('src/live/AiAssistant.css', 'utf8');
  expect(phone(trace)).toMatch(/\.ai-trace-head\s*\{\s*min-height:\s*44px/);
  expect(phone(readFileSync('src/live/housebot/stream/stream.css', 'utf8'))).toMatch(/\.hb-jump\s*\{\s*min-height:\s*44px/);
  expect(trace).toMatch(/prefers-reduced-motion: reduce[\s\S]*animation: none/);
  expect(readFileSync('src/live/assistantMarkdown.css', 'utf8')).toMatch(/prefers-reduced-motion: reduce[\s\S]*\.ai-caret \{ animation: none/);
});
