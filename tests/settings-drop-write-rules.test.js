import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ClaudeAdapter, mergeSettingsJson } from '../scripts/lib/adapters/claude.mjs';
import { rl } from '../scripts/lib/runtime.mjs';

// runtime.mjs opens a readline interface on import; close it so the runner exits.
after(() => rl.close());

const TEMPLATE_PATH = 'scripts/templates/claude/settings.json';
const templateContent = readFileSync(TEMPLATE_PATH, 'utf8');
const template = JSON.parse(templateContent);
const adapter = new ClaudeAdapter();

const WRITE_ALLOW = ['Write(./vault/**)'];
const WRITE_DENY = [
  'Write(./.env)', 'Write(./.env.*)', 'Write(./**/.env)', 'Write(./**/.env.*)',
  'Write(./secrets/**)', 'Write(./**/secrets/**)',
];

const merge = (local) => JSON.parse(mergeSettingsJson(templateContent, JSON.stringify(local)));
const toolsOf = (agent) => {
  const out = adapter.transformAgent(readFileSync(`scripts/templates/agentes/${agent}.md`, 'utf8'), agent);
  return (out.match(/^tools: (.*)$/m)?.[1] ?? '').split(', ');
};

test('template does not contain Write rules and keeps Edit equivalents', () => {
  const { allow, deny } = template.permissions;
  assert.deepEqual([...allow, ...deny].filter((rule) => rule.startsWith('Write(')), []);
  for (const rule of [...WRITE_ALLOW, ...WRITE_DENY]) {
    const edit = rule.replace('Write(', 'Edit(');
    assert.ok(allow.includes(edit) || deny.includes(edit), `missing ${edit}`);
  }
});

test('mergeSettingsJson removes the seven known phobos write rules', () => {
  const merged = merge({ permissions: { allow: [...WRITE_ALLOW, 'Edit(./vault/**)'], deny: [...WRITE_DENY, 'Edit(./.env)'] } });
  assert.deepEqual([...merged.permissions.allow, ...merged.permissions.deny].filter((r) => r.startsWith('Write(')), []);
  assert.ok(merged.permissions.allow.includes('Edit(./vault/**)'));
  assert.ok(merged.permissions.deny.includes('Edit(./.env)'));
});

test('mergeSettingsJson preserves user defined write rules', () => {
  const merged = merge({ permissions: { allow: [...WRITE_ALLOW, 'Write(/custom/path)'], deny: [...WRITE_DENY, 'Write(./vault/custom)'] } });
  assert.ok(merged.permissions.allow.includes('Write(/custom/path)'));
  assert.ok(merged.permissions.deny.includes('Write(./vault/custom)'));
  assert.ok(!merged.permissions.allow.includes('Write(./vault/**)'));
});

test('mergeSettingsJson adds missing edit rules from template', () => {
  const merged = merge({ permissions: { allow: [...WRITE_ALLOW], deny: [...WRITE_DENY] } });
  assert.ok(merged.permissions.allow.includes('Edit(./vault/**)'));
  assert.ok(merged.permissions.deny.includes('Edit(./secrets/**)'));
});

test('mergeSettingsJson handles missing permissions gracefully', () => {
  assert.doesNotThrow(() => merge({}));
  assert.doesNotThrow(() => merge({ permissions: { allow: [], deny: [] } }));
  assert.doesNotThrow(() => merge({ permissions: {} }));
});

test('mergeSettingsJson is idempotent', () => {
  const local = JSON.stringify({ permissions: { allow: [...WRITE_ALLOW], deny: [...WRITE_DENY] } });
  const first = mergeSettingsJson(templateContent, local);
  assert.equal(mergeSettingsJson(templateContent, first), first);
});

test('researcher retains Bash with explicit tools block', () => {
  const tools = toolsOf('researcher');
  for (const tool of ['Bash', 'WebFetch', 'Read', 'Glob', 'Grep', 'Edit', 'Write', 'mcp__context7']) {
    assert.ok(tools.includes(tool), `researcher missing ${tool}`);
  }
});

test('agent without bash permission does not gain Bash from explicit tools block', () => {
  const planner = adapter.transformAgent(
    '---\ntools:\n  webfetch: true\npermission:\n  bash:\n    "*": deny\n---\nbody\n', 'planner-hard',
  );
  assert.doesNotMatch(planner.match(/^tools: (.*)$/m)?.[1] ?? '', /\bBash\b/);
  assert.ok(!toolsOf('phobos').includes('WebFetch'));
});
