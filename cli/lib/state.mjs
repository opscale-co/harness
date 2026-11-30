// .opscale/state.json: the sealed-by-hash stage ledger, plus the lazy staleness
// cascade that keeps later stages honest when an earlier artifact changes.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { orderedStages, stageDef } from './stages.mjs';

export function emptyState(projectType) {
  return { version: 1, projectType, activeStage: null, stages: {} };
}

export function loadState(p) {
  return JSON.parse(fs.readFileSync(p.state, 'utf8'));
}

export function saveState(p, state) {
  fs.mkdirSync(p.base, { recursive: true });
  fs.writeFileSync(p.state, JSON.stringify(state, null, 2) + '\n');
}

export function stageStatus(state, name) {
  return state.stages[name]?.status || 'pending';
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(f));
    else out.push(f);
  }
  return out;
}

// An artifact spec is a path under docs/plan/: "foo.json", a trailing "/" for a
// directory (every file under it), and a trailing "?" marks it optional.
function filesForArtifact(planDir, spec) {
  const optional = spec.endsWith('?');
  const clean = optional ? spec.slice(0, -1) : spec;
  const abs = path.join(planDir, clean);
  if (clean.endsWith('/')) {
    return fs.existsSync(abs) ? walk(abs).sort() : [];
  }
  if (fs.existsSync(abs)) return [abs];
  return optional ? [] : [abs]; // required-but-missing is still hashed as absent
}

export function hashArtifacts(planDir, artifacts) {
  const parts = [];
  for (const spec of artifacts) {
    for (const f of filesForArtifact(planDir, spec)) {
      const rel = path.relative(planDir, f);
      parts.push(fs.existsSync(f) ? `${rel}:${sha256(fs.readFileSync(f))}` : `${rel}:<absent>`);
    }
  }
  parts.sort();
  return sha256(Buffer.from(parts.join('\n')));
}

export function stageHash(planDir, stageName) {
  return hashArtifacts(planDir, stageDef(stageName).artifacts);
}

// Lazy staleness: a sealed stage whose artifacts no longer match their sealed
// hash becomes 'stale', and every later stage that was sealed cascades to
// 'stale' (it was validated against state that has since moved). Never promotes.
export function refreshStale(state, planDir) {
  const order = orderedStages(state.projectType);
  let broken = false;
  for (const name of order) {
    const st = state.stages[name];
    if (!st) { broken = true; continue; }
    if (st.status === 'sealed') {
      if (broken) { st.status = 'stale'; continue; }
      if (stageHash(planDir, name) !== st.hash) { st.status = 'stale'; broken = true; }
    } else {
      broken = true; // open / pending / stale all break the downstream chain
    }
  }
  return state;
}

export function firstUnsealed(state) {
  for (const n of orderedStages(state.projectType)) {
    if (stageStatus(state, n) !== 'sealed') return n;
  }
  return null;
}
