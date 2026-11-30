// Plan-closure tests: meta validation, the BRIEF/AGENTS renders, and the full
// `opscale gate plan` against a sealed-and-signed copy of the fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateMeta, renderBrief, renderAgents } from '../lib/plan.mjs';
import { main } from '../lib/dispatch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '..', '..');
const FIXTURE_PLAN = path.join(here, 'fixtures', 'sample-module', 'docs', 'plan');

function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p)); }

const PLAN_STAGES = ['process', 'dbml', 'bpmn', 'sipoc', 'graph', 'prepare'];

// A temp project with the fixture plan and every Plan stage sealed via the real
// validators, the dataset signed. Returns the project root.
async function sealedProject() {
  const root = tmp('opscale-plan-');
  fs.cpSync(path.join(here, 'fixtures', 'sample-module', 'docs'), path.join(root, 'docs'), { recursive: true });
  await main(['init', `--root=${root}`, '--type=module', `--skillsRepo=${REPO_ROOT}`]);
  for (const s of PLAN_STAGES) {
    assert.equal(await main(['begin', s, `--root=${root}`]), 0, `begin ${s}`);
    assert.equal(await main(['gate', s, `--root=${root}`]), 0, `gate ${s}`);
  }
  const prev = process.env.CLAUDECODE;
  delete process.env.CLAUDECODE;
  try {
    assert.equal(await main(['dataset', 'sign', `--root=${root}`, '--unattended', '--author=Dev <d@x>']), 0, 'sign');
  } finally {
    if (prev !== undefined) process.env.CLAUDECODE = prev;
  }
  return root;
}

test('validateMeta accepts a complete file and rejects a decision missing why', () => {
  assert.deepEqual(validateMeta({ decisions: [{ id: 'D1', what: 'x', why: 'y' }], assumptions: [], open_questions: [], sources: [] }), []);
  const errs = validateMeta({ decisions: [{ id: 'D1', what: 'x' }], assumptions: [], open_questions: [], sources: [] });
  assert.ok(errs.some((e) => e.includes("missing 'why'")));
});

test('BRIEF is business language — no stack terms', () => {
  const brief = renderBrief(FIXTURE_PLAN);
  assert.match(brief, /# BRIEF — ops\/widget/);
  assert.match(brief, /BR-01/);
  assert.match(brief, /Widget Line/); // glossary uses the business name
  for (const term of ['Table ', 'Eloquent', 'migration', 'Nova', 'PHP', 'varchar']) {
    assert.ok(!brief.includes(term), `BRIEF must not mention '${term}'`);
  }
});

test('AGENTS maps business steps to Action identifiers', () => {
  const agents = renderAgents(FIXTURE_PLAN);
  assert.match(agents, /# AGENTS — ops\/widget/);
  assert.match(agents, /`activate-widget`/);      // the Action identifier()
  assert.match(agents, /graph\.resolved\.json/);
});

test('gate plan passes on a sealed+signed project and renders BRIEF/AGENTS', async () => {
  const root = await sealedProject();
  const code = await main(['gate', 'plan', `--root=${root}`]);
  assert.equal(code, 0);
  const plan = path.join(root, 'docs', 'plan');
  assert.ok(fs.existsSync(path.join(plan, 'BRIEF.md')));
  assert.ok(fs.existsSync(path.join(plan, 'AGENTS.md')));
});

test('gate plan fails when the dataset is unsigned or metadata is missing', async () => {
  const root = await sealedProject();
  // drop the signature
  const sp = path.join(root, '.opscale', 'state.json');
  const st = JSON.parse(fs.readFileSync(sp, 'utf8'));
  delete st.datasetSignature;
  fs.writeFileSync(sp, JSON.stringify(st));
  const err = [];
  const log = console.error; console.error = (...a) => err.push(a.join(' '));
  let code;
  try { code = await main(['gate', 'plan', `--root=${root}`]); }
  finally { console.error = log; }
  assert.equal(code, 1);
  assert.match(err.join('\n'), /not signed/);
});
