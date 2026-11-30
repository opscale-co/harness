// .opscale/manifest.json — every generated file, with the graph nodes it came
// from, its layer, the skill (+ version) that wrote it, and the change that
// produced it. Populated by the Generate generators; read by `opscale drift`.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function emptyManifest() {
  return { version: 1, files: [] };
}

export function loadManifest(p) {
  return fs.existsSync(p.manifest) ? JSON.parse(fs.readFileSync(p.manifest, 'utf8')) : emptyManifest();
}

export function saveManifest(p, manifest) {
  fs.mkdirSync(p.base, { recursive: true });
  fs.writeFileSync(p.manifest, JSON.stringify(manifest, null, 2) + '\n');
}

export function hashFile(abs) {
  return crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
}

// Record (or replace) one generated file. `entry`: { path, nodes[], layer,
// skill, skillVersion?, change?, kind? } where kind is 'code' (default) or 'test'.
export function recordArtifact(manifest, root, entry) {
  const abs = path.join(root, entry.path);
  const full = {
    path: entry.path,
    sha256: fs.existsSync(abs) ? hashFile(abs) : null,
    nodes: entry.nodes || [],
    layer: entry.layer || null,
    skill: entry.skill || null,
    skillVersion: entry.skillVersion || null,
    change: entry.change || null,
    kind: entry.kind || 'code',
  };
  const i = manifest.files.findIndex((f) => f.path === entry.path);
  if (i >= 0) manifest.files[i] = full; else manifest.files.push(full);
  return full;
}
