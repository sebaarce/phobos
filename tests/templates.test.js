import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildAgentHooksBlock } from '../scripts/lib/adapters/claude.mjs';
import { rl } from '../scripts/lib/runtime.mjs';

// runtime.mjs opens a readline interface on import; close it so the runner exits.
after(() => rl.close());

const AGENTS_DIR = 'scripts/templates/agentes';
const BASH_LANGS = new Set(['bash', 'sh', 'shell', 'powershell', 'pwsh']);
const IGNORE_MARKER = '<!-- bash-lint: ignore -->';

// Quoted strings are data, not shell syntax: strip them before scanning.
const FORBIDDEN = [
  ['cd', /(^|\s)cd\s/],
  ['&&', /&&/],
  [';', /;/],
  ['|', /\|/],
  ['2>', /2>/],
  ['>', />/],
  ['<', /</],
  ['$(', /\$\(/],
  ['backtick', /`/],
  ['$VAR', /\$[A-Za-z_{]/],
  ['absolute path', /(^|\s)(\/|[A-Za-z]:[\\/])/],
];

const agentFiles = readdirSync(AGENTS_DIR)
  .filter((name) => name.endsWith('.md') && name !== 'SECURITY.md')
  .map((name) => join(AGENTS_DIR, name));

function readLines(file) {
  return readFileSync(file, 'utf8').split(/\r?\n/);
}

function findViolations(file) {
  const lines = readLines(file);
  const violations = [];
  let lang = null;
  let skip = false;
  lines.forEach((line, index) => {
    const fence = line.trim().match(/^```(\w*)/);
    if (fence) {
      if (lang === null) {
        lang = fence[1].toLowerCase();
        skip = (lines[index - 1] || '').trim() === IGNORE_MARKER;
      } else {
        lang = null;
        skip = false;
      }
      return;
    }
    if (lang === null || skip || !BASH_LANGS.has(lang)) return;
    // Quoted strings, <placeholders> and trailing "# comments" are not shell syntax.
    const code = line
      .replace(/"[^"]*"|'[^']*'/g, '""')
      .replace(/<[^<>\s]+>/g, 'X')
      .replace(/\s#.*$/, '');
    for (const [name, regex] of FORBIDDEN) {
      if (regex.test(code)) violations.push(`${file}:${index + 1} [${name}] ${line.trim()}`);
    }
  });
  return violations;
}

test('every agent template has the Bash rules block', () => {
  for (const file of agentFiles) {
    assert.match(readFileSync(file, 'utf8'), /^## Bash rules/m, file);
  }
});

test('no ls ... 2>/dev/null existence checks remain', () => {
  for (const file of agentFiles) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /ls\s+[^\n]*2>\/dev\/null/, file);
  }
});

test('no cat/Get-Content piped into grep/Select-String', () => {
  const pipe = /(cat|Get-Content)\s+[^\n]*\|\s*(grep|Select-String)/;
  for (const file of agentFiles) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), pipe, file);
  }
});

test('no docker compose chained with node via &&', () => {
  for (const file of agentFiles) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /docker compose[^\n]*&&[^\n]*node/, file);
  }
});

test('researcher and reviewer activate --bash-tokens, others do not', () => {
  for (const agent of ['researcher', 'reviewer']) {
    assert.match(buildAgentHooksBlock(agent), /--bash-tokens "/, agent);
  }
  assert.doesNotMatch(buildAgentHooksBlock('programmer'), /--bash-tokens/);
});

test('fenced shell blocks contain no forbidden Bash patterns', () => {
  const violations = agentFiles.flatMap(findViolations);
  assert.deepEqual(violations, [], '\n' + violations.join('\n'));
});
