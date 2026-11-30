// opscale review — the Review phase RUNS the technical checks (linters, static
// analysis, architecture, security) and records the result. A check that could
// not run is reported `not-executed`, never `pass` — Review never approves what
// it did not actually verify.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// A check: { id, cmd, requires?: [envVar, ...] }. It is `not-executed` when it
// has no command, a required env var is missing, or its tool is absent (exit
// 127); `pass` on exit 0; `fail` on any other non-zero exit.
export function runReview(root, cfg) {
  const checks = [];
  for (const c of cfg.reviewChecks || []) {
    const missingEnv = (c.requires || []).filter((v) => !process.env[v]);
    if (!c.cmd) {
      checks.push({ id: c.id, status: 'not-executed', reason: 'no command configured' });
      continue;
    }
    if (missingEnv.length) {
      checks.push({ id: c.id, status: 'not-executed', reason: `missing ${missingEnv.join(', ')}` });
      continue;
    }
    const res = spawnSync(c.cmd, { cwd: root, shell: true, encoding: 'utf8' });
    const exit = res.status == null ? 127 : res.status;
    const output = ((res.stdout || '') + (res.stderr || '')).trim();
    if (exit === 127) {
      checks.push({ id: c.id, status: 'not-executed', reason: 'tool not found', output });
    } else {
      checks.push({ id: c.id, status: exit === 0 ? 'pass' : 'fail', exit, output });
    }
  }
  const summary = {
    pass: checks.filter((c) => c.status === 'pass').length,
    fail: checks.filter((c) => c.status === 'fail').length,
    notExecuted: checks.filter((c) => c.status === 'not-executed').length,
  };
  return { ranAt: new Date().toISOString(), checks, summary };
}

// Attribute a generated file to the skill that wrote it (and its graph nodes),
// via the manifest — so a Review finding can name who produced the offending file.
export function attributePath(manifest, relPath) {
  const entry = (manifest.files || []).find((f) => f.path === relPath);
  return entry ? { skill: entry.skill, nodes: entry.nodes, layer: entry.layer } : null;
}

export function writeReview(p, report) {
  fs.mkdirSync(p.base, { recursive: true });
  fs.writeFileSync(path.join(p.base, 'review.json'), JSON.stringify(report, null, 2) + '\n');
}
