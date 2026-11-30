// Enforcement (ring 1 guard, hook install, ring 3 staged drift).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { guardDecision } from '../lib/guard.mjs';
import { main } from '../lib/dispatch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(here, '..', 'bin', 'opscale.mjs');
const PROTECTED = ['src/Models/**', 'src/Services/Actions/**'];

function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p)); }

test('guard denies the human dataset, rendered projections and internals', () => {
  const st = { stages: {} };
  for (const rel of [
    'docs/plan/prepare.json',
    'docs/plan/process.mmd', 'docs/plan/dbml.dbml', 'docs/plan/bpmn.bpmn',
    'docs/plan/prepare.feature', 'docs/plan/graph.json', 'docs/plan/graph.resolved.json',
    'docs/plan/BRIEF.md', 'docs/plan/AGENTS.md', 'docs/plan/sipoc/activate-widget.md',
    '.opscale/state.json', '.claude/hooks/x.mjs',
  ]) {
    assert.equal(guardDecision(rel, st, PROTECTED).decision, 'deny', rel);
  }
});

test('guard allows plan sources and metadata, denies protected code with no open stage', () => {
  const st = { stages: {} };
  assert.equal(guardDecision('docs/plan/process.json', st, PROTECTED).decision, 'allow');
  assert.equal(guardDecision('docs/plan/context/process.meta.json', st, PROTECTED).decision, 'allow');
  assert.equal(guardDecision('docs/plan/context/names.md', st, PROTECTED).decision, 'allow');
  assert.equal(guardDecision('src/Other.php', st, PROTECTED).decision, 'allow');
  const d = guardDecision('src/Models/Widget.php', st, PROTECTED);
  assert.equal(d.decision, 'deny');
  assert.match(d.reason, /opscale begin|opscale change/);
});

test('guard allows a protected write inside an open Generate stage or an active change', () => {
  const open = { activeStage: 'domain', stages: { domain: { status: 'open' } } };
  assert.equal(guardDecision('src/Models/Widget.php', open, PROTECTED).decision, 'allow');
  const change = { activeChange: 'add-field', stages: {} };
  assert.equal(guardDecision('src/Models/Widget.php', change, PROTECTED).decision, 'allow');
  const closed = { activeStage: 'domain', stages: { domain: { status: 'sealed' } } };
  assert.equal(guardDecision('src/Models/Widget.php', closed, PROTECTED).decision, 'deny');
});

test('init installs the PreToolUse guard hook', async () => {
  const root = tmp('opscale-hook-');
  await main(['init', `--root=${root}`, '--type=module']);
  const settings = JSON.parse(fs.readFileSync(path.join(root, '.claude', 'settings.json'), 'utf8'));
  const pre = settings.hooks.PreToolUse;
  assert.ok(pre.some((h) => h.matcher === 'Edit|Write|MultiEdit'
    && h.hooks.some((x) => x.command === 'opscale guard')));
});

test('the live guard hook denies a protected write via stdin', () => {
  const root = tmp('opscale-guard-');
  spawnSync(process.execPath, [BIN, 'init', `--root=${root}`, '--type=module']);
  const payload = JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: path.join(root, 'src/Models/Widget.php') } });
  const res = spawnSync(process.execPath, [BIN, 'guard'], { input: payload, encoding: 'utf8' });
  const out = JSON.parse(res.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  // a non-protected write is allowed (no output)
  const ok = spawnSync(process.execPath, [BIN, 'guard'],
    { input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: path.join(root, 'README.md') } }), encoding: 'utf8' });
  assert.equal(ok.stdout.trim(), '');
});

test('drift --staged blocks a protected file staged without an active change', async () => {
  const root = tmp('opscale-staged-');
  spawnSync('git', ['init', '-q'], { cwd: root });
  spawnSync('git', ['config', 'user.email', 't@x'], { cwd: root });
  spawnSync('git', ['config', 'user.name', 'T'], { cwd: root });
  await main(['init', `--root=${root}`, '--type=module']);
  fs.mkdirSync(path.join(root, 'src/Models'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/Models/Widget.php'), '<?php class Widget {}');
  spawnSync('git', ['add', 'src/Models/Widget.php'], { cwd: root });

  const err = [];
  const log = console.error; console.error = (...a) => err.push(a.join(' '));
  let code;
  try { code = await main(['drift', '--staged', `--root=${root}`]); }
  finally { console.error = log; }
  assert.equal(code, 1);
  assert.match(err.join('\n'), /Widget\.php/);

  // the same change inside an active change passes
  const sp = path.join(root, '.opscale', 'state.json');
  const st = JSON.parse(fs.readFileSync(sp, 'utf8'));
  st.activeChange = 'add-widget';
  fs.writeFileSync(sp, JSON.stringify(st));
  assert.equal(await main(['drift', '--staged', `--root=${root}`]), 0);
});
