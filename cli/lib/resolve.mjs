// opscale graph resolve — a deterministic projection of graph.json into a flat
// nodes + typed-edges graph with content inlined, plus entity / business-rule /
// scenario nodes. graph.json stays the source of truth and is not modified.
//
// Edge types:
//   contains      parent → child (module → subprocess → step → operation → composed op)
//   reads/writes  crud operation → entity (read ⇒ reads; create|update|delete ⇒ writes)
//   governed_by   logic operation → business rule (BR-NN)
//   verified_by   subprocess / operation → scenario (from prepare.json `when`)
// (implemented_by / tested_by are added after Generate — Fase 3.)
import fs from 'node:fs';
import path from 'node:path';

function readJson(planDir, name) {
  return JSON.parse(fs.readFileSync(path.join(planDir, name), 'utf8'));
}

export function resolveGraph(planDir) {
  const process_ = readJson(planDir, 'process.json');
  const dbml = readJson(planDir, 'dbml.json');
  const bpmn = readJson(planDir, 'bpmn.json');
  const sipoc = readJson(planDir, 'sipoc.json');
  const graph = readJson(planDir, 'graph.json');
  let prepare = { scenarios: [] };
  try { prepare = readJson(planDir, 'prepare.json'); } catch { /* dataset optional until authored */ }

  const nodes = [];
  const edges = [];
  const ids = new Set();
  const addNode = (n) => { if (!ids.has(n.id)) { ids.add(n.id); nodes.push(n); } };
  const addEdge = (from, to, type) => edges.push({ from, to, type });

  // index every bpmn operation (top-level + composed) by code
  const opByCode = {};
  for (const steps of Object.values(bpmn.operations || {})) {
    for (const ops of Object.values(steps)) {
      for (const op of ops) {
        opByCode[op.code] = op;
        for (const c of op.operations || []) opByCode[c.code] = c;
      }
    }
  }

  // module
  const moduleId = process_.module.subdomain;
  addNode({ id: moduleId, kind: 'module', title: moduleId, ref: 'process.json#/module', data: process_.module });

  // hierarchy from graph.json, with process/bpmn content inlined
  const spByCode = Object.fromEntries(process_.subprocesses.map((s) => [s.code, s]));
  for (const sp of graph.subprocesses || []) {
    const spd = spByCode[sp.id];
    addNode({ id: sp.id, kind: 'subprocess', title: spd?.name ?? sp.id, ref: sp.ref,
      data: { name: spd?.name, description: spd?.description, trigger: spd?.trigger, endsWith: spd?.endsWith } });
    addEdge(moduleId, sp.id, 'contains');
    for (const step of sp.steps || []) {
      const std = (spd?.steps || []).find((s) => s.code === step.id);
      addNode({ id: step.id, kind: 'step', title: std?.title ?? step.id, ref: step.ref,
        data: { title: std?.title, description: std?.description } });
      addEdge(sp.id, step.id, 'contains');
      for (const op of step.operations || []) addOperation(op, step.id);
    }
  }

  function addOperation(node, parentId) {
    const op = opByCode[node.id];
    addNode({ id: node.id, kind: 'operation', opType: op?.type, title: opTitle(op, node.id), ref: node.ref, data: op });
    addEdge(parentId, node.id, 'contains');
    if (op?.type === 'crud' && op.entity) {
      addEdge(node.id, op.entity, op.action === 'read' ? 'reads' : 'writes');
    }
    if (op?.type === 'logic') {
      for (const br of op.rules || []) addEdge(node.id, br, 'governed_by');
    }
    for (const c of node.operations || []) addOperation(c, node.id);
  }

  // entities
  (dbml.entities || []).forEach((e, i) => addNode({
    id: e.code, kind: 'entity', title: e.name, ref: `dbml.json#/entities/${i}`,
    data: { name: e.name, description: e.description, fields: e.fields, relationships: e.relationships },
  }));

  // business rules (module-unique, defined in the SIPOCs)
  (sipoc.sipocs || []).forEach((s, si) => (s.businessRules || []).forEach((br, bi) => addNode({
    id: br.code, kind: 'business-rule', title: br.code, ref: `sipoc.json#/sipocs/${si}/businessRules/${bi}`,
    data: { text: br.text, definedIn: s.id },
  })));

  // scenarios + verified_by edges
  (prepare.scenarios || []).forEach((sc, i) => {
    const id = `SC-${String(i + 1).padStart(2, '0')}`;
    addNode({ id, kind: 'scenario', title: sc.title, ref: `prepare.json#/scenarios/${i}`,
      data: { subprocess: sc.subprocess, title: sc.title } });
    if (ids.has(sc.subprocess)) addEdge(sc.subprocess, id, 'verified_by');
    for (const w of sc.when || []) if (w.op && ids.has(w.op)) addEdge(w.op, id, 'verified_by');
  });

  return { module: { id: moduleId, ref: 'process.json#/module' }, nodes, edges };
}

// After Generate, fold the manifest into the resolved graph: a file node per
// generated artifact, and an implemented_by / tested_by edge from each source
// node to it (direction: node → file). Mutates and returns `resolved`.
export function mergeManifestEdges(resolved, manifest) {
  const ids = new Set(resolved.nodes.map((n) => n.id));
  for (const f of manifest.files || []) {
    const fileId = `file:${f.path}`;
    if (!ids.has(fileId)) {
      ids.add(fileId);
      resolved.nodes.push({ id: fileId, kind: 'file', title: f.path, data: { layer: f.layer, skill: f.skill, kind: f.kind } });
    }
    const type = f.kind === 'test' ? 'tested_by' : 'implemented_by';
    for (const n of f.nodes || []) {
      if (ids.has(n)) resolved.edges.push({ from: n, to: fileId, type });
    }
  }
  return resolved;
}

function opTitle(op, code) {
  if (!op) return code;
  if (op.type === 'crud') return `${op.action} ${op.entity}`;
  if (op.type === 'logic') return op.id;
  if (op.type === 'output') return op.content;
  return op.code || code;
}

// Structural validation: no dangling edges, and the structural hierarchy is fully
// connected. Detail-node orphans (an entity/BR/scenario touched by no edge) are
// warnings, not errors — a minimal module may define an entity no operation hits.
export function validateResolved(resolved) {
  const errors = [];
  const warnings = [];
  const ids = new Set(resolved.nodes.map((n) => n.id));
  for (const e of resolved.edges) {
    if (!ids.has(e.from)) errors.push(`edge '${e.type}' from unknown node '${e.from}'`);
    if (!ids.has(e.to)) errors.push(`edge '${e.type}' to unknown node '${e.to}'`);
  }
  const contained = new Set(resolved.edges.filter((e) => e.type === 'contains').map((e) => e.to));
  for (const n of resolved.nodes) {
    if (['subprocess', 'step', 'operation'].includes(n.kind) && !contained.has(n.id)) {
      errors.push(`hierarchy node '${n.id}' (${n.kind}) has no container — orphan`);
    }
  }
  const touched = new Set();
  for (const e of resolved.edges) { touched.add(e.from); touched.add(e.to); }
  for (const n of resolved.nodes) {
    if (['entity', 'business-rule', 'scenario'].includes(n.kind) && !touched.has(n.id)) {
      warnings.push(`${n.kind} node '${n.id}' is referenced by no edge — orphan`);
    }
  }
  return { errors, warnings };
}
