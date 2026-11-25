#!/usr/bin/env node
/**
 * Stone House AI-Native Documentation & Skills Gate (`node scripts/check-docs.mjs`)
 *
 * Enforces 4 invariants across the repository:
 * 1. Human-owner governance header in AGENTS.md & @AGENTS.md routing in CLAUDE.md
 * 2. Parity and valid YAML frontmatter across .agents/skills/* and .claude/skills
 * 3. Zero broken relative file/image links across all active Markdown docs (excluding docs/archive/)
 * 4. Zero ephemeral release-digest drift (sha256:...) inside timeless architecture/spec docs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARCHIVE_DIR = path.join(ROOT, 'docs', 'archive');

const REQUIRED_SKILLS = [
  'stonehouse-ui-copy',
  'stonehouse-contracts-backend',
  'stonehouse-integrations-safety',
  'stonehouse-ops-release',
];

const STATIC_SPEC_FILES = [
  'AGENTS.md',
  'CLAUDE.md',
  'README.md',
  'backend/README.md',
  'contracts/README.md',
  'docs/architecture/system-overview.md',
  'docs/architecture/design-system.md',
];

const APP_ROUTE_RE =
  /^(https?:|mailto:|tel:|data:|#|\/v1(\/|$)|\/projects(\/|$)|\/connections(\/|$|#|\?)|\/campus(\/|$)|\/settings(\/|$|#)|\/messages(\/|$)|\/subscriptions(\/|$)|\/finance(\/|$)|\/ledger(\/|$)|\/collection(\/|$))/;

const errors = [];

// 1. Governance Entry Check
const agentsPath = path.join(ROOT, 'AGENTS.md');
const claudePath = path.join(ROOT, 'CLAUDE.md');

if (!fs.existsSync(agentsPath)) {
  errors.push('Missing root AGENTS.md');
} else {
  const head = fs.readFileSync(agentsPath, 'utf8').slice(0, 400);
  if (!head.includes('ATTENTION:') || !head.includes('HUMAN')) {
    errors.push('AGENTS.md must retain the top HUMAN-owner governance lock notice');
  }
}

if (!fs.existsSync(claudePath)) {
  errors.push('Missing root CLAUDE.md');
} else {
  const claudeTxt = fs.readFileSync(claudePath, 'utf8');
  if (!claudeTxt.includes('@AGENTS.md')) {
    errors.push('CLAUDE.md must import @AGENTS.md as single source of truth');
  }
}

// 2. Repo Skills Parity & Frontmatter Check
const agentsSkillsDir = path.join(ROOT, '.agents', 'skills');
const claudeSkillsDir = path.join(ROOT, '.claude', 'skills');

for (const skillName of REQUIRED_SKILLS) {
  const skillMd = path.join(agentsSkillsDir, skillName, 'SKILL.md');
  if (!fs.existsSync(skillMd)) {
    errors.push(`Missing required repo skill: .agents/skills/${skillName}/SKILL.md`);
    continue;
  }
  const content = fs.readFileSync(skillMd, 'utf8');
  if (!/^---\n[\s\S]*?name:\s*\S+[\s\S]*?description:\s*\S+[\s\S]*?\n---/.test(content)) {
    errors.push(`Invalid YAML frontmatter in .agents/skills/${skillName}/SKILL.md`);
  }
}

if (!fs.existsSync(claudeSkillsDir)) {
  errors.push('Missing .claude/skills symlink to .agents/skills');
} else {
  const realAgents = fs.realpathSync(agentsSkillsDir);
  const realClaude = fs.realpathSync(claudeSkillsDir);
  if (realAgents !== realClaude) {
    errors.push(`.claude/skills (${realClaude}) does not point to .agents/skills (${realAgents})`);
  }
}

// 3. Walk Active Markdown Files & Verify Relative Links
function collectMarkdown(dir, list = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['.git', 'node_modules', 'dist', '.backup'].includes(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (full === ARCHIVE_DIR) continue;
    if (ent.isDirectory()) {
      collectMarkdown(full, list);
    } else if (ent.isFile() && ent.name.endsWith('.md')) {
      list.push(full);
    }
  }
  return list;
}

const activeMdFiles = collectMarkdown(ROOT);
let checkedLinks = 0;

for (const mdFile of activeMdFiles) {
  const raw = fs.readFileSync(mdFile, 'utf8');
  // Strip fenced code blocks and inline code spans before extracting markdown links
  const stripped = raw.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]+`/g, '');
  const linkRe = /!?\[[^\]]*\]\(([^)]+)\)/g;
  let match;
  while ((match = linkRe.exec(stripped)) !== null) {
    const href = match[1].trim().replace(/^<|>$/g, '').split(/\s+/)[0];
    if (!href || APP_ROUTE_RE.test(href)) continue;

    const cleanRel = href.split('#')[0].split('?')[0];
    if (!cleanRel) continue;

    checkedLinks += 1;
    const resolved = path.resolve(path.dirname(mdFile), decodeURIComponent(cleanRel));
    if (!fs.existsSync(resolved)) {
      const relSource = path.relative(ROOT, mdFile);
      errors.push(`Broken relative link in ${relSource}: "${href}"`);
    }
  }
}

// 4. Ephemeral Release-Receipt Drift Check in Static Spec Docs
const DIGEST_RE = /sha256:[0-9a-f]{12,}/i;
for (const relPath of STATIC_SPEC_FILES) {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) {
    errors.push(`Missing core spec document: ${relPath}`);
    continue;
  }
  const content = fs.readFileSync(full, 'utf8');
  if (DIGEST_RE.test(content)) {
    errors.push(
      `Ephemeral image digest (sha256:...) found in static spec ${relPath}; move release receipts to CHANGELOG.md`
    );
  }
}

if (errors.length > 0) {
  console.error(`check-docs FAILED (${errors.length} issue${errors.length === 1 ? '' : 's'}):`);
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(
  `check-docs OK: ${activeMdFiles.length} active markdown files, ${checkedLinks} relative links, ${REQUIRED_SKILLS.length} repo skills verified.`
);
