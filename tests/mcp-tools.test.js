import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClaudeAdapter, mergeSettingsJson } from '../scripts/lib/adapters/claude.mjs';
import { rl } from '../scripts/lib/runtime.mjs';

after(() => rl.close());

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const adapter = new ClaudeAdapter();
const researcherTemplate = readFileSync(join(REPO_ROOT, 'scripts/templates/agentes/researcher.md'), 'utf8');
const WRITE_TOOLS = ['mcp__atlassian__executeWrite', 'mcp__atlassian__executeDestructive'];

// transformAgent resuelve .mcp.json contra cwd(); cada caso corre en un proyecto temporal.
function withProject(mcpServers, fn) {
  const originalCwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), 'phobos-mcp-'));
  if (mcpServers) writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers }));
  process.chdir(dir);
  try {
    return fn();
  } finally {
    process.chdir(originalCwd);
    rmSync(dir, { recursive: true, force: true });
  }
}

function researcherFrontmatter(template = researcherTemplate) {
  const out = adapter.transformAgent(template, 'researcher');
  const field = (key) => out.match(new RegExp(`^${key}: (.*)$`, 'm'))?.[1] ?? '';
  return { tools: field('tools'), disallowedTools: field('disallowedTools') };
}

test('researcher atlassian: read tools individually, write tools disallowed', () => {
  withProject({ atlassian: { type: 'http', url: 'https://example.invalid/mcp' } }, () => {
    const { tools, disallowedTools } = researcherFrontmatter();
    assert.match(tools, /\bmcp__atlassian__getJiraIssue\b/);
    assert.match(tools, /\bmcp__atlassian__searchJiraIssuesUsingJql\b/);
    assert.match(tools, /\bmcp__atlassian__getAccessibleAtlassianResources\b/);
    assert.doesNotMatch(tools, /mcp__atlassian(?!__)/, 'no server-wide mcp__atlassian');
    for (const tool of WRITE_TOOLS) {
      assert.doesNotMatch(tools, new RegExp(tool));
      assert.ok(disallowedTools.includes(tool), `${tool} must be disallowed`);
    }
  });
});

test('researcher atlassian: mcp_write_opt_in exposes write tools', () => {
  withProject({ atlassian: {} }, () => {
    const optIn = researcherTemplate.replace(/^permission:\n/m, 'permission:\n  mcp_write_opt_in: true\n');
    const { tools, disallowedTools } = researcherFrontmatter(optIn);
    for (const tool of WRITE_TOOLS) {
      assert.ok(tools.includes(tool));
      assert.ok(!disallowedTools.includes(tool));
    }
  });
});

test('researcher without atlassian in .mcp.json gets no atlassian tools', () => {
  withProject({ context7: {} }, () => {
    const { tools, disallowedTools } = researcherFrontmatter();
    assert.doesNotMatch(tools, /atlassian/);
    assert.doesNotMatch(disallowedTools, /atlassian/);
  });
});

test('only researcher receives atlassian tools', () => {
  withProject({ atlassian: {} }, () => {
    const programmer = readFileSync(join(REPO_ROOT, 'scripts/templates/agentes/programmer.md'), 'utf8');
    assert.doesNotMatch(adapter.transformAgent(programmer, 'programmer'), /atlassian/);
  });
});

test('uncurated server is skipped and warned once', () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (msg) => warnings.push(String(msg));
  try {
    withProject({ 'uncurated-demo': {} }, () => {
      researcherFrontmatter();
      const { tools } = researcherFrontmatter();
      assert.doesNotMatch(tools, /uncurated-demo/);
    });
  } finally {
    console.warn = originalWarn;
  }
  const events = warnings.map((w) => JSON.parse(w)).filter((w) => w.server === 'uncurated-demo');
  assert.equal(events.length, 1);
  assert.equal(events[0].event, 'mcp_server_uncurated');
});

test('settings merge keeps user customizations and adds the global bash hook', () => {
  const template = readFileSync(join(REPO_ROOT, 'scripts/templates/claude/settings.json'), 'utf8');
  const local = JSON.stringify({
    enabledMcpjsonServers: ['atlassian'],
    env: { PHOBOS_ALLOW_COMPLEX_BASH: '1' },
    permissions: { allow: ['Bash(custom *)'], deny: [] },
    hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'node mine.js' }] }] },
  });
  const merged = JSON.parse(mergeSettingsJson(template, local));
  assert.deepEqual(merged.enabledMcpjsonServers, ['atlassian', 'context7']);
  assert.equal(merged.env.PHOBOS_ALLOW_COMPLEX_BASH, '1');
  assert.ok(merged.permissions.allow.includes('Bash(custom *)'));
  assert.ok(merged.permissions.allow.includes('WebFetch'));
  const commands = merged.hooks.PreToolUse.flatMap((e) => e.hooks.map((h) => h.command));
  assert.ok(commands.includes('node mine.js'));
  assert.ok(commands.some((c) => c.includes('guard-global.cjs')));
  // Idempotente: re-mergear no cambia nada.
  const once = mergeSettingsJson(template, local);
  assert.equal(mergeSettingsJson(template, once), once);
});

const settingsTemplate = readFileSync(join(REPO_ROOT, 'scripts/templates/claude/settings.json'), 'utf8');

test('settings merge allows curated read MCP tools of declared servers, never write tools', () => {
  withProject({ atlassian: {}, 'uncurated-demo': {} }, () => {
    const local = JSON.stringify({ permissions: { allow: ['Bash(custom *)'] } });
    const merged = JSON.parse(mergeSettingsJson(settingsTemplate, local));
    assert.ok(merged.permissions.allow.includes('Bash(custom *)'));
    assert.ok(merged.permissions.allow.includes('mcp__atlassian__getJiraIssue'));
    assert.ok(merged.permissions.allow.includes('mcp__atlassian__executeRead'));
    for (const tool of WRITE_TOOLS) assert.ok(!merged.permissions.allow.includes(tool));
    assert.ok(!merged.permissions.allow.some((p) => p.includes('uncurated-demo')));
    const once = mergeSettingsJson(settingsTemplate, JSON.stringify(merged));
    assert.deepEqual(JSON.parse(once), merged);
  });
});

test('settings install transform and no .mcp.json add no atlassian allow', () => {
  withProject({ atlassian: {} }, () => {
    const installed = JSON.parse(adapter.transformSettings(settingsTemplate));
    assert.ok(installed.permissions.allow.includes('mcp__atlassian__searchConfluence'));
  });
  withProject(null, () => {
    const installed = JSON.parse(adapter.transformSettings(settingsTemplate));
    assert.ok(!installed.permissions.allow.some((p) => p.startsWith('mcp__atlassian')));
  });
});

test('settings merge leaves invalid local JSON untouched', () => {
  assert.equal(mergeSettingsJson('{}', '{ not json'), '{ not json');
});

test('claude adapter tracks and installs guard-global hook', () => {
  assert.ok(adapter.trackedFiles().some((f) => f.dst === '.claude/hooks/guard-global.cjs'));
  assert.ok(adapter.trackedFiles().find((f) => f.dst === '.claude/settings.json').merge === 'settings');
});
