// opscale change — the iteration lifecycle. A change is a working copy of the
// Plan under .opscale/changes/<slug>/plan/; `delta` is computed (never authored)
// by diffing the resolved graph of the working copy against the current one; the
// MVP is just the first change (an all-ADDED delta against an empty graph).
//
// This is a native backend behind a thin boundary — cli/lib/sdd/ can translate
// to OpenSpec (D1) without the rest of the CLI changing.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveGraph } from './resolve.mjs';

const EMPTY = { module: null, nodes: [], edges: [] };

function resolveOrEmpty(planDir) {
  return fs.existsSync(path.join(planDir, 'graph.json')) ? resolveGraph(planDir) : EMPTY;
}

const dataKey = (n) => JSON.stringify(n.data ?? null);

// Pure delta between two resolved graphs: ADDED / REMOVED / MODIFIED per node,
// grouped into the impact by ontology kind.
export function graphDiff(oldR, newR) {
  const o = new Map((oldR.nodes || []).map((n) => [n.id, n]));
  const n = new Map((newR.nodes || []).map((n) => [n.id, n]));
  const nodes = [];
  for (const [id, node] of n) {
    if (!o.has(id)) nodes.push({ id, kind: node.kind, status: 'ADDED' });
    else if (dataKey(node) !== dataKey(o.get(id))) nodes.push({ id, kind: node.kind, status: 'MODIFIED' });
  }
  for (const [id, node] of o) if (!n.has(id)) nodes.push({ id, kind: node.kind, status: 'REMOVED' });
  const impact = {};
  for (const x of nodes) (impact[x.kind] ||= []).push({ id: x.id, status: x.status });
  return { empty: nodes.length === 0, nodes, impact };
}

// Map each changed node to the manifest files that implement/test it (derived impact).
export function deltaFiles(delta, manifest) {
  const changed = new Set(delta.nodes.map((n) => n.id));
  const files = [];
  for (const f of manifest.files || []) {
    if ((f.nodes || []).some((id) => changed.has(id))) files.push({ path: f.path, nodes: f.nodes, layer: f.layer });
  }
  return files;
}

// --- lifecycle --------------------------------------------------------------

export function changesDir(p) { return path.join(p.base, 'changes'); }
export function changeDir(p, slug) { return path.join(changesDir(p), slug); }
export function changePlanDir(p, slug) { return path.join(changeDir(p, slug), 'plan'); }

function gitClean(root) {
  const res = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
  if (res.status !== 0) return true; // not a git repo — nothing to block on
  return (res.stdout || '').trim() === '';
}

export function newChange(p, root, slug, state, { force } = {}) {
  if (state.activeChange) return { ok: false, reason: `change '${state.activeChange}' is already active — archive it first` };
  if (slug !== 'mvp' && !state.mvpArchived && !force) {
    return { ok: false, reason: 'the MVP change is not archived yet — close it before iterating (or pass --force)' };
  }
  if (!force && !gitClean(root)) {
    return { ok: false, reason: 'working tree is not clean — commit or stash first (or pass --force)' };
  }
  const dir = changeDir(p, slug);
  if (fs.existsSync(dir)) return { ok: false, reason: `change '${slug}' already exists` };
  const planDir = changePlanDir(p, slug);
  fs.mkdirSync(planDir, { recursive: true });
  // seed the working copy from the current Plan (empty for the first mvp change)
  const current = path.join(root, 'docs', 'plan');
  if (fs.existsSync(current)) fs.cpSync(current, planDir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'proposal.md'),
    `# Change: ${slug}\n\n> What changes in the domain, in business language. Written by a person via opscale-iterate.\n`);
  state.activeChange = slug;
  return { ok: true, dir, planDir };
}

export function computeDelta(p, root, state) {
  if (!state.activeChange) return { ok: false, reason: 'no active change — run `opscale change new <slug>`' };
  const slug = state.activeChange;
  const oldR = resolveOrEmpty(path.join(root, 'docs', 'plan'));
  const newR = resolveOrEmpty(changePlanDir(p, slug));
  const delta = graphDiff(oldR, newR);
  fs.writeFileSync(path.join(changeDir(p, slug), 'delta.json'), JSON.stringify(delta, null, 2) + '\n');
  return { ok: true, slug, delta };
}

export function archiveChange(p, root, state) {
  if (!state.activeChange) return { ok: false, reason: 'no active change to archive' };
  const slug = state.activeChange;
  const planDir = changePlanDir(p, slug);
  if (!fs.existsSync(planDir)) return { ok: false, reason: `change '${slug}' has no working copy` };
  // merge the working copy into docs/plan
  fs.cpSync(planDir, path.join(root, 'docs', 'plan'), { recursive: true });
  // archive the change dir
  const date = new Date().toISOString().slice(0, 10);
  const archiveRoot = path.join(changesDir(p), 'archive');
  fs.mkdirSync(archiveRoot, { recursive: true });
  fs.renameSync(changeDir(p, slug), path.join(archiveRoot, `${date}-${slug}`));
  state.activeChange = null;
  if (slug === 'mvp') state.mvpArchived = true;
  return { ok: true, slug, archivedAs: `${date}-${slug}` };
}
