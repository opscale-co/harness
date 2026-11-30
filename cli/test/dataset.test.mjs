// dataset subcommand tests — against the sample-module fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scaffoldTemplate, coverage } from '../lib/dataset.mjs';
import { main } from '../lib/dispatch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PLAN = path.join(here, 'fixtures', 'sample-module', 'docs', 'plan');

function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p)); }

function copyPlanInto(root) {
  const dst = path.join(root, 'docs', 'plan');
  fs.cpSync(FIXTURE_PLAN, dst, { recursive: true });
  return dst;
}

async function run(args) {
  const err = [];
  const log = console.error;
  console.error = (...a) => err.push(a.join(' '));
  try { return { code: await main(args), err: err.join('\n') }; }
  finally { console.error = log; }
}

test('scaffold lays out one null-valued scenario per subprocess', () => {
  const t = scaffoldTemplate(FIXTURE_PLAN);
  assert.equal(t.scenarios.length, 1);
  const sc = t.scenarios[0];
  assert.equal(sc.subprocess, 'SP-01');
  assert.equal(sc.title, null);
  // created entity + its has_many child are both laid out, all values null
  assert.deepEqual(Object.keys(sc.given).sort(), ['widget', 'widget-line']);
  assert.ok(Object.values(sc.given.widget).every((v) => v === null));
  assert.deepEqual(sc.when.map((w) => w.op), ['SP-01-01-C01', 'SP-01-02-L01']);
});

test('coverage passes on the complete fixture dataset', () => {
  assert.deepEqual(coverage(FIXTURE_PLAN), []);
});

test('coverage fails when a subprocess or BR is uncovered', () => {
  const root = tmp('opscale-cov-');
  const plan = copyPlanInto(root);
  fs.writeFileSync(path.join(plan, 'prepare.json'), JSON.stringify({ scenarios: [] }));
  const fails = coverage(plan);
  assert.ok(fails.some((f) => f.includes('SP-01')));
  assert.ok(fails.some((f) => f.includes('BR-01')));
});

test('dataset check passes on the fixture (references + coverage)', async () => {
  const r = await run(['dataset', 'check', `--dir=${FIXTURE_PLAN}`]);
  assert.equal(r.code, 0, r.err);
});

test('dataset sign refuses inside a Claude Code session', async () => {
  const root = tmp('opscale-sign-cc-');
  copyPlanInto(root);
  await main(['init', `--root=${root}`, '--type=module']);
  const prev = process.env.CLAUDECODE;
  process.env.CLAUDECODE = '1';
  try {
    const r = await run(['dataset', 'sign', `--root=${root}`, '--unattended', '--author=Nobody <n@x>']);
    assert.equal(r.code, 1);
    assert.match(r.err, /Claude Code session/);
  } finally {
    if (prev === undefined) delete process.env.CLAUDECODE; else process.env.CLAUDECODE = prev;
  }
});

test('dataset sign records a signature when a person runs it', async () => {
  const root = tmp('opscale-sign-ok-');
  copyPlanInto(root);
  await main(['init', `--root=${root}`, '--type=module']);
  const prev = process.env.CLAUDECODE;
  delete process.env.CLAUDECODE;
  try {
    const r = await run(['dataset', 'sign', `--root=${root}`, '--unattended', '--author=Dev <d@x>']);
    assert.equal(r.code, 0, r.err);
    const state = JSON.parse(fs.readFileSync(path.join(root, '.opscale', 'state.json'), 'utf8'));
    assert.equal(state.datasetSignature.author, 'Dev <d@x>');
    assert.match(state.datasetSignature.hash, /^[0-9a-f]{64}$/);
  } finally {
    if (prev !== undefined) process.env.CLAUDECODE = prev;
  }
});
