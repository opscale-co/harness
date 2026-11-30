// opscale drift — parity between the graph, the manifest, and the code on disk.
// Stack-agnostic: it reasons about the manifest (which the generators populate)
// and the configured protected paths, never about a language or framework.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveGraph } from './resolve.mjs';
import { hashFile } from './manifest.mjs';
import { isProtectedPath } from './guard.mjs';

// Nodes the ontology says MUST have an implementation: every entity, and every
// standalone/first-level Logic operation (its Action).
function requiresArtifact(node) {
  return node.kind === 'entity' || (node.kind === 'operation' && node.opType === 'logic');
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f, out);
    else out.push(f);
  }
  return out;
}

// A protected glob like "src/Models/**" → every file under src/Models.
function filesUnderProtected(root, globs) {
  const files = new Set();
  for (const g of globs || []) {
    const star = g.indexOf('*');
    const base = star >= 0 ? g.slice(0, star).replace(/\/$/, '') : g;
    for (const abs of walk(path.join(root, base))) {
      files.add(path.relative(root, abs));
    }
  }
  return files;
}

// ring 3: block a commit that stages a protected file without an active change.
export function driftStaged(root, state, protectedPaths) {
  const errors = [];
  const res = spawnSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'],
    { cwd: root, encoding: 'utf8' });
  if (res.status !== 0) return errors; // not a git repo / nothing staged
  const staged = (res.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean);
  const protectedStaged = staged.filter((f) => isProtectedPath(f, protectedPaths));
  if (protectedStaged.length && !state.activeChange) {
    for (const f of protectedStaged) {
      errors.push(`'${f}' is a protected file staged for commit without an active change — make protected edits inside \`opscale change\``);
    }
  }
  return errors;
}

export function driftCheck(root, planDir, manifest, protectedPaths) {
  const errors = [];
  const resolved = resolveGraph(planDir);
  const nodeIds = new Set(resolved.nodes.map((n) => n.id));
  const manifestPaths = new Set(manifest.files.map((f) => f.path));
  const covered = new Set();

  // 1. every manifest artifact still exists, is unchanged, and maps to real nodes
  for (const f of manifest.files) {
    const abs = path.join(root, f.path);
    const nodes = (f.nodes || []).join(', ') || '(none)';
    if (!fs.existsSync(abs)) {
      errors.push(`missing artifact '${f.path}' for node(s) ${nodes} — deleted outside the pipeline; regenerate via \`opscale change\``);
    } else if (f.sha256 && hashFile(abs) !== f.sha256) {
      errors.push(`'${f.path}' changed outside the pipeline (node(s) ${nodes}) — edit it through \`opscale change\`, not by hand`);
    }
    for (const n of f.nodes || []) {
      if (!nodeIds.has(n)) errors.push(`artifact '${f.path}' maps to unknown graph node '${n}'`);
      else covered.add(n);
    }
  }

  // 2. every node that must have an artifact has one
  for (const node of resolved.nodes.filter(requiresArtifact)) {
    if (!covered.has(node.id)) {
      errors.push(`graph node '${node.id}' (${node.kind}${node.opType ? ' ' + node.opType : ''}) has no artifact in the manifest`);
    }
  }

  // 3. every file under a protected path is tracked in the manifest
  for (const rel of filesUnderProtected(root, protectedPaths)) {
    if (!manifestPaths.has(rel)) {
      errors.push(`'${rel}' is under a protected path but not in the manifest — hand-edited? add it through \`opscale change\``);
    }
  }

  return errors;
}
