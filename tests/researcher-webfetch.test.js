import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ClaudeAdapter } from '../scripts/lib/adapters/claude.mjs';
import { rl } from '../scripts/lib/runtime.mjs';

// runtime.mjs opens a readline interface on import; close it so the runner exits.
after(() => rl.close());

const AGENTS_DIR = 'scripts/templates/agentes';
const adapter = new ClaudeAdapter();

const readTemplate = (agent) => readFileSync(`${AGENTS_DIR}/${agent}.md`, 'utf8');

function splitFrontmatter(content) {
  const match = content.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  assert.ok(match, 'template has YAML frontmatter');
  return { frontmatter: match[1], body: match[2] };
}

function claudeFrontmatter(agent) {
  const out = adapter.transformAgent(readTemplate(agent), agent);
  const { frontmatter } = splitFrontmatter(out);
  const field = (key) => frontmatter.match(new RegExp(`^${key}: (.*)$`, 'm'))?.[1] ?? '';
  return { tools: field('tools'), disallowedTools: field('disallowedTools') };
}

test('researcher template declares WebFetch tool and allow permission', () => {
  const { frontmatter } = splitFrontmatter(readTemplate('researcher'));
  assert.match(frontmatter, /^tools:\n(?:\s+.*\n)*?\s+webfetch: true$/m);
  assert.match(frontmatter, /^permission:\n(?:\s+.*\n)*?\s+webfetch: allow$/m);
});

test('adapter generates researcher agent with WebFetch tool', () => {
  const { tools, disallowedTools } = claudeFrontmatter('researcher');
  assert.match(tools, /\bWebFetch\b/);
  assert.doesNotMatch(disallowedTools, /WebFetch/);
});

test('phobos agent maintains WebFetch denied', () => {
  const { frontmatter } = splitFrontmatter(readTemplate('phobos'));
  assert.match(frontmatter, /^\s+webfetch: false$/m);
  assert.match(frontmatter, /^\s+webfetch: deny$/m);
  const { tools, disallowedTools } = claudeFrontmatter('phobos');
  assert.doesNotMatch(tools, /WebFetch/);
  assert.match(disallowedTools, /WebFetch/);
});

test('only researcher receives WebFetch tool', () => {
  for (const agent of ['planner-hard', 'programmer', 'tester', 'reviewer', 'archivist']) {
    const { tools } = claudeFrontmatter(agent);
    assert.doesNotMatch(tools, /WebFetch/, `${agent} must not have WebFetch`);
  }
});

test('settings.json permissions.allow contains WebFetch', () => {
  const settings = JSON.parse(readFileSync('scripts/templates/claude/settings.json', 'utf8'));
  assert.ok(settings.permissions.allow.includes('WebFetch'));
  assert.match(claudeFrontmatter('phobos').disallowedTools, /WebFetch/);
});

test('researcher prompt contains timeout retry rule (advisory)', () => {
  const { body } = splitFrontmatter(readTemplate('researcher'));
  assert.match(body, /1 reintento solo ante timeout/);
  assert.match(body, /advisory/i);
});

test('researcher prompt prohibits curl/wget fallback (advisory)', () => {
  const { body } = splitFrontmatter(readTemplate('researcher'));
  assert.match(body, /never use `curl`, `wget`, or piped shell commands/);
  assert.match(body, /report the data as unavailable/i);
  assert.match(body, /advisory/i);
});
