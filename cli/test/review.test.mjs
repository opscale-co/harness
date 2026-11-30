// opscale review tests — stub check commands against a temp project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { attributePath } from '../lib/review.mjs';
import { paths } from '../lib/project.mjs';
import { main } from '../lib/dispatch.mjs';

function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p)); }

async function projectWithChecks(reviewChecks) {
  const root = tmp('opscale-review-');
  await main(['init', `--root=${root}`, '--type=module']);
  const p = paths(root);
  const cfg = JSON.parse(fs.readFileSync(p.config, 'utf8'));
  cfg.reviewChecks = reviewChecks;
  fs.writeFileSync(p.config, JSON.stringify(cfg, null, 2));
  return root;
}

function readReview(root) {
  return JSON.parse(fs.readFileSync(path.join(root, '.opscale', 'review.json'), 'utf8'));
}

test('review passes and writes review.json when every check passes', async () => {
  const root = await projectWithChecks([{ id: 'duster', cmd: 'exit 0' }, { id: 'rector', cmd: 'exit 0' }]);
  const code = await main(['review', `--root=${root}`]);
  assert.equal(code, 0);
  const r = readReview(root);
  assert.equal(r.summary.pass, 2);
  assert.ok(r.checks.every((c) => c.status === 'pass'));
});

test('a failing strict-rules check fails Review (exit 1)', async () => {
  const root = await projectWithChecks([{ id: 'larastan', cmd: 'exit 0' }, { id: 'strict-rules', cmd: 'exit 2' }]);
  const code = await main(['review', `--root=${root}`]);
  assert.equal(code, 1);
  const r = readReview(root);
  assert.equal(r.checks.find((c) => c.id === 'strict-rules').status, 'fail');
});

test('a check that could not run is not-executed, never approved (exit 2)', async () => {
  const root = await projectWithChecks([
    { id: 'duster', cmd: 'exit 0' },
    { id: 'sonar', cmd: 'sonar-scanner', requires: ['SONAR_TOKEN'] },
    { id: 'unconfigured' },
  ]);
  const code = await main(['review', `--root=${root}`]);
  assert.equal(code, 2, 'not-executed must not count as approved');
  const r = readReview(root);
  assert.equal(r.summary.notExecuted, 2);
  assert.match(r.checks.find((c) => c.id === 'sonar').reason, /SONAR_TOKEN/);
});

test('attributePath maps a file to the skill that generated it', () => {
  const manifest = { files: [{ path: 'src/Services/Actions/ActivateWidget.php', nodes: ['SP-01-02-L01'], skill: 'opscale-logic', layer: 'logic' }] };
  assert.deepEqual(attributePath(manifest, 'src/Services/Actions/ActivateWidget.php'), {
    skill: 'opscale-logic', nodes: ['SP-01-02-L01'], layer: 'logic',
  });
  assert.equal(attributePath(manifest, 'src/Models/Nope.php'), null);
});
