#!/usr/bin/env node
'use strict';
/*
 * Phobos enforcement hooks — global "simple Bash command" rule (PreToolUse,
 * matcher Bash). Registered in settings.json, so it runs for every agent
 * including the main Phobos thread. Denies (never asks) any command that
 * Claude Code cannot verify statically: cd, chaining, pipes, redirections,
 * variable expansion, command substitution and heredocs.
 * Conservative on purpose: quoted strings are NOT parsed, so `rg "a|b"` is denied.
 * Opt-out: set PHOBOS_ALLOW_COMPLEX_BASH=1 (e.g. in the `env` block of
 * .claude/settings.json); `phobos update` preserves it.
 */
const path = require('path');
const lib = require('./lib.cjs');

const RULE_ID = 'bash-simple-command';
const OPT_OUT_ENV = 'PHOBOS_ALLOW_COMPLEX_BASH';

const REASONS = {
  cd: 'Split into simple, separate calls without cd; use relative paths or git -C <path> instead.',
  expansion: 'Variable expansion, command substitution and heredoc require separate tool calls; use flags or arguments instead.',
  pipeRedirect: 'Rewrite without pipes/redirection; use separate tool calls or flags (e.g. --stat instead of | wc).',
  chain: 'Chain as separate Bash calls: one simple command per call.',
};

const CHAIN_SPLIT = /&&|\|\||;|&|\r?\n|\r/;

function startsWithCd(command) {
  return command.split(/&&|\|\||;|&|\||\r?\n|\r/).some((segment) => /^\s*(?:cd|pushd)(?:\s|$)/.test(segment));
}

/** Returns the actionable deny reason, or null when the command is simple. */
function evaluateBashCommand(command) {
  const text = String(command == null ? '' : command);
  if (startsWithCd(text)) return REASONS.cd;
  if (/<</.test(text) || /`/.test(text) || /\$\(/.test(text) || /\$[A-Za-z_{]/.test(text)) return REASONS.expansion;
  const withoutOr = text.replace(/\|\|/g, ' ');
  if (/>/.test(text) || /\|/.test(withoutOr)) return REASONS.pipeRedirect;
  if (CHAIN_SPLIT.test(text.trim())) return REASONS.chain;
  return null;
}

function isOptedOut(env) {
  const value = String((env || {})[OPT_OUT_ENV] || '').toLowerCase();
  return value === '1' || value === 'true';
}

function deny(projectDir, payload, command, reason) {
  lib.auditWrite(projectDir, {
    ts: new Date().toISOString(),
    session_id: payload.session_id || null,
    event: 'tool_denied',
    agent_type: payload.agent_type || payload.agent_name || payload.subagent_type || null,
    tool_name: 'Bash',
    rule_id: RULE_ID,
    reason,
    command_prefix: lib.truncate(command, 80),
  });
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    }),
  );
}

async function main() {
  if (isOptedOut(process.env)) return;
  const payload = await lib.readStdinJson();
  if (String(payload.tool_name || '') !== 'Bash') return;
  const input = payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : {};
  const command = String(input.command || '');
  const reason = evaluateBashCommand(command);
  if (!reason) return;
  const projectDir = process.env.CLAUDE_PROJECT_DIR || payload.cwd || process.cwd();
  deny(projectDir, payload, command, reason);
}

module.exports = { evaluateBashCommand, isOptedOut, RULE_ID, REASONS };

if (require.main === module) {
  // Fail-open: this is a usability rule, not a security boundary (guard.cjs is).
  main().catch((err) => {
    process.stderr.write(path.basename(__filename) + ': ' + (err && err.message ? err.message : String(err)) + '\n');
  });
}
