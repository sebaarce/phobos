import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const HOOK_PATH = join(REPO_ROOT, 'scripts/templates/hooks/guard-global.cjs');
const { evaluateBashCommand, REASONS } = createRequire(import.meta.url)(HOOK_PATH);

test('bash cd is denied with split-into-separate-calls reason', () => {
  for (const command of ['cd /path && git diff', 'cd src', 'ls; cd src', 'git status && cd ..']) {
    const reason = evaluateBashCommand(command);
    assert.equal(reason, REASONS.cd, command);
    assert.match(reason, /separate calls/);
    assert.match(reason, /git -C/);
  }
});

test('bash pipe and redirect are denied', () => {
  for (const command of ['git diff | head -30', 'echo hi > file.txt', 'echo hi >> file.txt', 'cmd 2>&1']) {
    assert.equal(evaluateBashCommand(command), REASONS.pipeRedirect, command);
  }
  assert.match(REASONS.pipeRedirect, /Rewrite without pipes/);
});

test('bash variable, substitution and heredoc are denied', () => {
  const commands = ['f=$file && cat $f', 'grep -r "${VAR}" .', 'echo `date`', 'echo $(date)', "cat <<'EOF'\nhi\nEOF"];
  for (const command of commands) {
    assert.equal(evaluateBashCommand(command), REASONS.expansion, command);
  }
  assert.match(REASONS.expansion, /use flags or arguments instead/);
});

test('bash chaining is denied', () => {
  for (const command of ['ls; ls', 'ls && ls', 'ls || ls', 'sleep 1 & ls', 'ls\nls']) {
    assert.equal(evaluateBashCommand(command), REASONS.chain, command);
  }
});

test('bash simple commands are allowed', () => {
  for (const command of ['git diff --stat', 'git -C src status', 'rg foo src', 'node --check a.mjs', '']) {
    assert.equal(evaluateBashCommand(command), null, command);
  }
});

test('bash false positive: pipe inside quotes is conservatively denied', () => {
  assert.equal(evaluateBashCommand('rg "a|b"'), REASONS.pipeRedirect);
});

function runHook(command, env = {}) {
  const projectDir = mkdtempSync(join(tmpdir(), 'phobos-guard-'));
  const result = spawnSync(process.execPath, [HOOK_PATH], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, session_id: 's1' }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir, PHOBOS_ALLOW_COMPLEX_BASH: '', ...env },
    encoding: 'utf8',
  });
  return { projectDir, result };
}

test('hook emits deny decision and audit entry with rule bash-simple-command', () => {
  const { projectDir, result } = runHook('cd /path && git diff');
  try {
    assert.equal(result.status, 0);
    const output = JSON.parse(result.stdout).hookSpecificOutput;
    assert.equal(output.permissionDecision, 'deny');
    assert.match(output.permissionDecisionReason, /separate calls/);
    const auditDir = join(projectDir, '.claude', 'audit');
    const entry = JSON.parse(readFileSync(join(auditDir, readdirSync(auditDir)[0]), 'utf8').trim());
    assert.equal(entry.rule_id, 'bash-simple-command');
    assert.equal(entry.event, 'tool_denied');
    assert.equal(entry.tool_name, 'Bash');
    assert.equal(entry.command_prefix, 'cd /path && git diff');
  } finally {
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test('hook stays silent for simple commands and with opt-out', () => {
  const simple = runHook('git diff --stat');
  const optOut = runHook('cd /path && git diff', { PHOBOS_ALLOW_COMPLEX_BASH: '1' });
  try {
    assert.equal(simple.result.stdout, '');
    assert.equal(optOut.result.stdout, '');
  } finally {
    rmSync(simple.projectDir, { recursive: true, force: true });
    rmSync(optOut.projectDir, { recursive: true, force: true });
  }
});

test('settings.json registers the global bash hook', () => {
  const settings = JSON.parse(readFileSync(join(REPO_ROOT, 'scripts/templates/claude/settings.json'), 'utf8'));
  const entry = settings.hooks.PreToolUse.find((e) => e.hooks.some((h) => h.command.includes('guard-global.cjs')));
  assert.equal(entry.matcher, 'Bash');
});

test('researcher blockage rule is present in the template', () => {
  const template = readFileSync(join(REPO_ROOT, 'scripts/templates/agentes/researcher.md'), 'utf8');
  assert.match(template, /MCP server unreachable/);
  assert.match(template, /do NOT fall back to WebFetch|Do NOT fall back to WebFetch/);
});
