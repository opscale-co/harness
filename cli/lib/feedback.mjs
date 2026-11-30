// opscale feedback — captures self-improvement signals locally and syncs a
// SANITIZED batch out. No golden-dataset value ever leaves the project: events
// are reduced to an allowlist of fields, so `given`/`expected`/`value` and any
// other raw data can never ride along.
import fs from 'node:fs';
import path from 'node:path';

// The only fields an event may carry out of the project.
const ALLOWED = ['ts', 'project', 'stage', 'skill', 'skillVersion', 'node', 'kind', 'ruleId', 'bullets', 'text'];

export function sanitizeEvent(e) {
  const out = {};
  for (const k of ALLOWED) if (e[k] !== undefined) out[k] = e[k];
  return out;
}

function feedbackDir(p) { return path.join(p.base, 'feedback'); }

export function addFeedback(p, project, { text, node, skill, stage }) {
  const event = sanitizeEvent({
    ts: new Date().toISOString(), project, kind: 'feedback', text, node, skill, stage,
  });
  const dir = feedbackDir(p);
  fs.mkdirSync(dir, { recursive: true });
  const day = event.ts.slice(0, 10);
  fs.appendFileSync(path.join(dir, `${day}.jsonl`), JSON.stringify(event) + '\n');
  return event;
}

export function loadEvents(p) {
  const out = [];
  const dir = feedbackDir(p);
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.jsonl')) continue;
      for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
        if (line.trim()) { try { out.push(JSON.parse(line)); } catch { /* skip bad line */ } }
      }
    }
  }
  return out;
}

// Also fold in the local telemetry (runs/*.jsonl) as signal events.
export function loadRuns(p) {
  const out = [];
  if (fs.existsSync(p.runs)) {
    for (const f of fs.readdirSync(p.runs)) {
      if (!f.endsWith('.jsonl')) continue;
      for (const line of fs.readFileSync(path.join(p.runs, f), 'utf8').split('\n')) {
        if (line.trim()) { try { out.push(JSON.parse(line)); } catch { /* skip */ } }
      }
    }
  }
  return out;
}

// Produce the sanitized batch to sync out (every event reduced to the allowlist).
export function syncBatch(p, project) {
  return loadEvents(p).map((e) => sanitizeEvent({ project, ...e }));
}
