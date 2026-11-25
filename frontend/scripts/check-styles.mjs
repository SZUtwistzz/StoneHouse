#!/usr/bin/env node
// Inline-style budget (plan §3.4). Counts `style={{` in src/**/*.tsx and fails above the recorded budget.
//   npm run check:styles            → check
//   npm run check:styles -- --lower → write the current count as the new budget (only ever lowers it)
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const budgetFile = join(root, 'scripts', 'inline-style-budget.json');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (path.endsWith('.tsx') && !/\.test\.tsx$/.test(path)) out.push(path);
  }
  return out;
}

const perFile = {};
let total = 0;
for (const file of walk(join(root, 'src'))) {
  const count = (readFileSync(file, 'utf8').match(/style=\{\{/g) ?? []).length;
  if (count) perFile[relative(root, file)] = count;
  total += count;
}

const budget = JSON.parse(readFileSync(budgetFile, 'utf8'));
if (process.argv.includes('--lower')) {
  if (total > budget.max) {
    console.error(`check:styles — refusing to raise the budget (${budget.max} → ${total}).`);
    process.exit(1);
  }
  writeFileSync(budgetFile, JSON.stringify({ ...budget, max: total, updated: new Date().toISOString().slice(0, 10) }, null, 2) + '\n');
  console.log(`check:styles — budget set to ${total}.`);
  process.exit(0);
}

const top = Object.entries(perFile).sort((a, b) => b[1] - a[1]).slice(0, 8)
  .map(([file, n]) => `  ${String(n).padStart(4)}  ${file}`).join('\n');
if (total > budget.max) {
  console.error(`check:styles — ${total} inline style objects, budget is ${budget.max}. Use tokens and classes instead.\n${top}`);
  process.exit(1);
}
console.log(`check:styles — ${total} / ${budget.max} inline style objects (target < ${budget.target}).`);
if (process.argv.includes('--verbose')) console.log(top);
