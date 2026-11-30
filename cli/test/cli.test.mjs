// CLI behaviour tests. The stage machine (order, seal, stale cascade) is tested
// against a stub validator resolved exactly as in production; the gate-fail path
// is tested against the real opscale-process validator on a broken artifact.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../lib/dispatch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '..', '..');

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// Run a command, capturing exit code + stdout/stderr.
async function run(args) {
  const out = [];
  const err = [];
  const log = console.log;
  const error = console.error;
  console.log = (...a) => out.push(a.join(' '));
  console.error = (...a) => err.push(a.join(' '));
  try {
    const code = await main(args);
    return { code, out: out.join('\n'), err: err.join('\n') };
  } finally {
    console.log = log;
    console.error = error;
  }
}

function writePlan(root, rel, content) {
  const f = path.join(root, 'docs', 'plan', rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, content);
}

function readState(root) {
  return JSON.parse(fs.readFileSync(path.join(root, '.opscale', 'state.json'), 'utf8'));
}

// A fake skills repo whose validators exit with STUB_EXIT (default 0), resolved
// by the gate exactly like the real ones.
function stubSkillsRepo(stages) {
  const repo = tmp('opscale-stub-');
  for (const s of stages) {
    const dir = path.join(repo, 'skills', `opscale-${s}`, 'scripts');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `validate-${s}.mjs`),
      'process.exit(Number(process.env.STUB_EXIT || 0));\n');
  }
  return repo;
}

// Seal a plan stage against the stub: write dummy artifacts, begin, gate.
async function sealStub(root, stage, files) {
  for (const [rel, content] of Object.entries(files)) writePlan(root, rel, content);
  const b = await run(['begin', stage, `--root=${root}`]);
  assert.equal(b.code, 0, `begin ${stage}: ${b.err}`);
  const g = await run(['gate', stage, `--root=${root}`]);
  assert.equal(g.code, 0, `gate ${stage}: ${g.err}`);
}

test('init writes state with all stages pending', async () => {
  const root = tmp('opscale-init-');
  const r = await run(['init', `--root=${root}`, '--type=module']);
  assert.equal(r.code, 0);
  const st = readState(root);
  assert.equal(st.projectType, 'module');
  assert.equal(st.activeStage, null);
  assert.deepEqual(st.stages, {});
  const s = await run(['status', '--json', `--root=${root}`]);
  const parsed = JSON.parse(s.out);
  assert.equal(parsed.next, 'process');
  assert.ok(parsed.stages.every((x) => x.status === 'pending'));
});

test('begin refuses an out-of-order stage and names the command', async () => {
  const root = tmp('opscale-order-');
  await run(['init', `--root=${root}`, '--type=module']);
  const r = await run(['begin', 'bpmn', `--root=${root}`]);
  assert.equal(r.code, 1);
  assert.match(r.err, /cannot begin 'bpmn'/);
  // names the first unsealed prerequisite as the command to run next
  assert.match(r.err, /opscale begin process/);
});

test('gate seals a stage and advances the active pointer', async () => {
  const root = tmp('opscale-seal-');
  const skillsRepo = stubSkillsRepo(['process']);
  await run(['init', `--root=${root}`, '--type=module', `--skillsRepo=${skillsRepo}`]);
  await sealStub(root, 'process', {
    'process.json': '{"module":{}}', 'process.mmd': 'flowchart TD', 'context/names.md': '# Names',
  });
  const st = readState(root);
  assert.equal(st.stages.process.status, 'sealed');
  assert.ok(st.stages.process.hash);
  assert.equal(st.activeStage, 'dbml');
});

test('modifying a sealed artifact marks it and all later stages stale', async () => {
  const root = tmp('opscale-stale-');
  const skillsRepo = stubSkillsRepo(['process', 'dbml']);
  await run(['init', `--root=${root}`, '--type=module', `--skillsRepo=${skillsRepo}`]);
  await sealStub(root, 'process', {
    'process.json': '{"module":{"a":1}}', 'process.mmd': 'flowchart TD', 'context/names.md': '# Names',
  });
  await sealStub(root, 'dbml', { 'dbml.json': '{"prefix":"BIL"}', 'dbml.dbml': 'Table x {}' });

  // tamper with the earliest sealed artifact
  writePlan(root, 'process.json', '{"module":{"a":2}}');

  const s = await run(['status', '--json', `--root=${root}`]);
  const byName = Object.fromEntries(JSON.parse(s.out).stages.map((x) => [x.name, x.status]));
  assert.equal(byName.process, 'stale');
  assert.equal(byName.dbml, 'stale', 'later sealed stage must cascade to stale');
});

test('gate fails (no seal) when the real validator rejects the artifact', async () => {
  const root = tmp('opscale-real-');
  await run(['init', `--root=${root}`, '--type=module', `--skillsRepo=${REPO_ROOT}`]);
  writePlan(root, 'process.json', '{"not":"a valid process"}');
  const b = await run(['begin', 'process', `--root=${root}`]);
  assert.equal(b.code, 0);
  const g = await run(['gate', 'process', `--root=${root}`]);
  assert.notEqual(g.code, 0, 'a broken process.json must fail the real validator');
  assert.notEqual(readState(root).stages.process.status, 'sealed');
});

test('gate refuses to run out of order', async () => {
  const root = tmp('opscale-gate-order-');
  const skillsRepo = stubSkillsRepo(['bpmn']);
  await run(['init', `--root=${root}`, '--type=module', `--skillsRepo=${skillsRepo}`]);
  const g = await run(['gate', 'bpmn', `--root=${root}`]);
  assert.equal(g.code, 1);
  assert.match(g.err, /earlier stage 'process'/);
});
