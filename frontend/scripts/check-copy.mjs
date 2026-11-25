#!/usr/bin/env node
// Main-surface copy guard (plan §6.3). Parses src/pages/** and src/live/** with the TypeScript
// compiler, collects rendered text and string literals, and counts banned implementation words.
// Connection / settings surfaces are allow-listed in copy-allowlist.json (each entry has a reason).
// Counts are held to a per-file baseline in copy-baseline.json: they may only go down.
//   npm run check:copy             → check
//   npm run check:copy -- --list   → print every hit
//   npm run check:copy -- --lower  → record current counts (refuses to raise any file)
//   --init only works while the baseline is empty (PR-0).
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('..', import.meta.url));
const allowlist = JSON.parse(readFileSync(join(root, 'scripts', 'copy-allowlist.json'), 'utf8'));
const baselineFile = join(root, 'scripts', 'copy-baseline.json');

export const BANNED = [
  'Calends', 'MCP', '令牌', 'Agent', 'Alertmanager', 'Uptime Kuma', '127.0.0.1', '新加坡', '广州',
  '服务端', '字段', '快照', '缓存', '只读', '仅读', '接口', '（北京时间）',
];
const TIER = /(^|[^A-Za-z0-9_])L[0-3](?![A-Za-z0-9_])/;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(tsx?|jsx?)$/.test(name) && !/\.test\.|\.d\.ts$/.test(name)) out.push(path);
  }
  return out;
}

const allowed = file => allowlist.entries.some(entry => file === entry.path || file.startsWith(entry.path.endsWith('/') ? entry.path : entry.path + '/'));

function texts(file) {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = [];
  const push = (node, text) => {
    const value = text.trim();
    if (!value) return;
    if (value.startsWith('/v1/')) return;            // API paths
    if (/^L[0-3]$/.test(value)) return;               // tier enum values compared in code, never rendered alone
    found.push({ line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: value });
  };
  const visit = node => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isLiteralTypeNode(node)) return;           // type-level string unions
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'console') return;
    if (ts.isJsxText(node)) push(node, node.text);
    else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const parent = node.parent;
      if (parent && (ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent)) && parent.name === node) return; // keys
      if (parent && ts.isElementAccessExpression(parent) && parent.argumentExpression === node) return;
      push(node, node.text);
    } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) push(node, node.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const hits = {};
for (const dir of ['src/pages', 'src/live']) {
  for (const path of walk(join(root, dir))) {
    const file = relative(root, path).split(sep).join('/');
    if (allowed(file)) continue;
    for (const { line, text } of texts(path)) {
      const words = BANNED.filter(word => text.includes(word));
      if (TIER.test(text)) words.push('L0–L3');
      for (const word of words) (hits[file] ??= []).push({ line, word, text: text.length > 70 ? text.slice(0, 70) + '…' : text });
    }
  }
}

const counts = Object.fromEntries(Object.entries(hits).map(([file, list]) => [file, list.length]).sort());
const total = Object.values(counts).reduce((a, b) => a + b, 0);
const baseline = JSON.parse(readFileSync(baselineFile, 'utf8'));

if (process.argv.includes('--list')) {
  for (const [file, list] of Object.entries(hits)) for (const hit of list) console.log(`${file}:${hit.line}  [${hit.word}]  ${hit.text}`);
}

const regressions = Object.entries(counts).filter(([file, n]) => n > (baseline.files[file] ?? 0));
const init = process.argv.includes('--init') && Object.keys(baseline.files).length === 0;
if (process.argv.includes('--lower') || init) {
  if (regressions.length && !init) {
    console.error('check:copy — refusing to raise the baseline:\n' + regressions.map(([f, n]) => `  ${f}: ${baseline.files[f] ?? 0} → ${n}`).join('\n'));
    process.exit(1);
  }
  writeFileSync(baselineFile, JSON.stringify({ total, updated: new Date().toISOString().slice(0, 10), files: counts }, null, 2) + '\n');
  console.log(`check:copy — baseline set to ${total} hits in ${Object.keys(counts).length} files.`);
  process.exit(0);
}

if (regressions.length) {
  console.error('check:copy — implementation words on main surfaces increased (see plan §6.3):');
  for (const [file, n] of regressions) {
    console.error(`  ${file}: ${baseline.files[file] ?? 0} → ${n}`);
    for (const hit of hits[file]) console.error(`    ${file}:${hit.line}  [${hit.word}]  ${hit.text}`);
  }
  process.exit(1);
}
console.log(`check:copy — ${total} hits (baseline ${baseline.total}); allow-listed: ${allowlist.entries.length} paths.`);
