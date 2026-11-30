#!/usr/bin/env python3
"""lint_skills.py — layer-1 static linter for every skill under skills/.

Deterministic, no LLM, runs in seconds. Discovers skills by walking skills/
(any directory with a SKILL.md). Language-agnostic by design: syntax checking
for scripts/ is dispatched through the `compilers` map in skills.config.yml,
never hardcoded here.

Errors (exit code 1):
  - frontmatter: valid YAML with `name` and `description`
  - `name` kebab-case and equal to the directory name
  - `description` between 50 and 500 characters
  - every bundle path referenced in SKILL.md exists
  - scripts/ files compile (via the config `compilers` map)
  - no embedded secrets (API keys, tokens, passwords, private keys)
  - skills are authored in English — Spanish prose in frontmatter or body is a
    hard error (proper-noun labels inside **bold** / "quotes" / `code` /
    blockquotes are allowed, since they name user-domain artifacts or are
    verbatim operator-facing dialogue)
  - a references/playbook.md lesson referencing an identifier that also appears
    in evals/ (the self-improvement loop overfitting to its own tests)

Warnings (never break the build unless --strict):
  - SKILL.md over 500 lines (move content to references/)
  - more than 5 uppercase ALWAYS/NEVER/MUST (rules instead of reasons)
  - references/*.md over 300 lines without a table of contents
  - script extension with no registered compiler
  - possible eval overfitting: identifiers shared by evals/ and SKILL.md
  - description not framed around *when* to use, missing a pushy closure, or
    missing a scope limit ("Not for ...")
  - an extra SKILL.md nested in a subdirectory (only one per skill)
  - scripts/ present but the body never points to an entry-point script
  - non-imperative phrasing ("the user should", "you should probably")
  - no examples or fenced code blocks in the body

Usage:
    python3 tools/lint_skills.py                 # all skills
    python3 tools/lint_skills.py skills/foo ...  # specific skills
    python3 tools/lint_skills.py --json          # machine-readable, for CI
    python3 tools/lint_skills.py --strict        # warnings become failures
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pipeline_config import (  # noqa: E402
    YamlSubsetError,
    discover_skills,
    load_config,
    parse_yaml,
)

SKIP_DIRS = {"node_modules", ".git", "__pycache__", ".pytest_cache", "vendor"}
TEXT_EXTS = {
    ".md", ".txt", ".json", ".yml", ".yaml", ".py", ".sh", ".php", ".js",
    ".mjs", ".cjs", ".ts", ".tmpl", ".xml", ".sql", ".env", ".ini", ".toml",
}
NAME_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
DESCRIPTION_MIN, DESCRIPTION_MAX = 50, 500
SKILL_MD_MAX_LINES = 500
REFERENCE_MAX_LINES = 300
IMPERATIVE_MAX = 5


def _read(path, errors="strict"):
    with open(path, encoding="utf-8", errors=errors) as fh:
        return fh.read()


def finding(level, check, message, file=None, line=None):
    return {"level": level, "check": check, "message": message,
            "file": file, "line": line}


# ---------------------------------------------------------------------------
# Frontmatter
# ---------------------------------------------------------------------------

FRONTMATTER_RE = re.compile(r"^---\n(.*?)\n---\n?", re.S)


def parse_frontmatter(text):
    """Returns (frontmatter_dict | None, body, error_message | None)."""
    m = FRONTMATTER_RE.match(text)
    if not m:
        return None, text, "no YAML frontmatter block (--- ... ---) at top of SKILL.md"
    try:
        fm = parse_yaml(m.group(1))
    except (YamlSubsetError, Exception) as e:  # PyYAML errors too
        return None, text[m.end():], f"frontmatter is not valid YAML: {e}"
    if not isinstance(fm, dict):
        return None, text[m.end():], "frontmatter must be a YAML mapping"
    return fm, text[m.end():], None


def check_frontmatter(skill_dir, fm, fm_error, description_max=DESCRIPTION_MAX):
    out = []
    if fm_error:
        out.append(finding("error", "frontmatter", fm_error, "SKILL.md", 1))
        return out
    name = fm.get("name")
    desc = fm.get("description")
    if not isinstance(name, str) or not name.strip():
        out.append(finding("error", "frontmatter", "missing `name` in frontmatter", "SKILL.md", 1))
    else:
        name = name.strip()
        if not NAME_RE.match(name):
            out.append(finding("error", "name", f"name '{name}' is not kebab-case", "SKILL.md", 1))
        dirname = os.path.basename(os.path.normpath(skill_dir))
        if name != dirname:
            out.append(finding("error", "name",
                               f"name '{name}' != directory name '{dirname}'", "SKILL.md", 1))
    if not isinstance(desc, str) or not desc.strip():
        out.append(finding("error", "frontmatter", "missing `description` in frontmatter", "SKILL.md", 1))
    else:
        n = len(desc.strip())
        if not (DESCRIPTION_MIN <= n <= description_max):
            out.append(finding("error", "description",
                               f"description is {n} chars; must be {DESCRIPTION_MIN}-{description_max}",
                               "SKILL.md", 1))
    return out


# ---------------------------------------------------------------------------
# Referenced paths exist
# ---------------------------------------------------------------------------

PATH_REF_RE = re.compile(
    r"(?:[A-Za-z0-9_.{}<>*\-]+/)*(?:scripts|references|assets|templates|evals)/[A-Za-z0-9_.{}<>*\-/]+"
)


def check_referenced_paths(skill_dir, skill_md_text, repo_root=None):
    from pipeline_config import REPO_ROOT
    repo_root = repo_root or REPO_ROOT
    out = []
    seen = set()
    for m in PATH_REF_RE.finditer(skill_md_text):
        ref = m.group(0).rstrip(".,;:)]}\"'")
        if ref in seen or any(c in ref for c in "{<*"):
            continue  # placeholder or glob, not a literal path
        seen.add(ref)
        line = skill_md_text.count("\n", 0, m.start()) + 1
        if os.path.exists(os.path.join(skill_dir, ref)):
            continue
        if os.path.exists(os.path.join(repo_root, ref)):
            # Resolves from the monorepo root but not from the bundle: works
            # in-repo, breaks the moment the skill is packaged standalone.
            out.append(finding("warning", "cross-bundle-path",
                               f"SKILL.md references '{ref}' — outside this bundle "
                               "(resolves in the monorepo, breaks standalone packaging)",
                               "SKILL.md", line))
        else:
            out.append(finding("error", "missing-path",
                               f"SKILL.md references '{ref}' but it does not exist in the bundle",
                               "SKILL.md", line))
    return out


# ---------------------------------------------------------------------------
# Scripts compile (dispatched via config `compilers`)
# ---------------------------------------------------------------------------

def iter_bundle_files(root):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and not d.startswith(".")]
        for fn in filenames:
            if not fn.startswith("."):
                yield os.path.join(dirpath, fn)


def check_scripts_compile(skill_dir, compilers):
    out = []
    scripts_dir = os.path.join(skill_dir, "scripts")
    if not os.path.isdir(scripts_dir):
        return out
    warned_exts = set()
    missing_bins = set()
    for path in sorted(iter_bundle_files(scripts_dir)):
        rel = os.path.relpath(path, skill_dir)
        ext = os.path.splitext(path)[1].lower()
        cmd = compilers.get(ext)
        if not cmd:
            if ext and ext not in warned_exts:
                warned_exts.add(ext)
                out.append(finding("warning", "compile",
                                   f"no compiler registered for '{ext}' (add it to skills.config.yml compilers)",
                                   rel))
            continue
        argv = shlex.split(cmd) + [path]
        if argv[0] in missing_bins:
            continue
        try:
            proc = subprocess.run(argv, capture_output=True, text=True, timeout=60)
        except FileNotFoundError:
            missing_bins.add(argv[0])
            out.append(finding("warning", "compile",
                               f"compiler '{argv[0]}' not found on this host; skipping '{ext}' files"))
            continue
        except subprocess.TimeoutExpired:
            out.append(finding("error", "compile", f"compiler timed out on {rel}", rel))
            continue
        if proc.returncode != 0:
            detail = (proc.stderr.strip() or proc.stdout.strip()).splitlines()
            detail = detail[-1] if detail else f"exit {proc.returncode}"
            out.append(finding("error", "compile", f"does not compile: {detail}", rel))
    return out


# ---------------------------------------------------------------------------
# Secrets
# ---------------------------------------------------------------------------

SECRET_PATTERNS = [
    ("aws-access-key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("private-key", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("github-token", re.compile(r"\bghp_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b")),
    ("slack-token", re.compile(r"\bxox[baprs]-[A-Za-z0-9][A-Za-z0-9-]{10,}\b")),
    ("api-key", re.compile(r"\bsk-(?:ant-)?[A-Za-z0-9_-]{24,}\b")),
    ("credential-assignment",
     re.compile(r"(?i)\b(api[_-]?key|secret|token|password|passwd)\b\s*[:=]\s*['\"]([^'\"\s]{12,})['\"]")),
]
PLACEHOLDER_RE = re.compile(
    r"(?i)xxx|\.\.\.|<|\{|\$|your|example|placeholder|dummy|changeme|redacted"
    r"|\\\\|::|->"  # class paths / code references, not credential values
)


def check_secrets(skill_dir):
    out = []
    for path in sorted(iter_bundle_files(skill_dir)):
        if os.path.splitext(path)[1].lower() not in TEXT_EXTS:
            continue
        rel = os.path.relpath(path, skill_dir)
        try:
            text = _read(path, errors="ignore")
        except OSError:
            continue
        for label, pattern in SECRET_PATTERNS:
            for m in pattern.finditer(text):
                value = m.group(2) if label == "credential-assignment" and m.lastindex else m.group(0)
                if label == "credential-assignment" and PLACEHOLDER_RE.search(value):
                    continue
                line = text.count("\n", 0, m.start()) + 1
                out.append(finding("error", "secret",
                                   f"possible embedded secret ({label})", rel, line))
    return out


# ---------------------------------------------------------------------------
# Warnings: size, imperatives, reference TOCs
# ---------------------------------------------------------------------------

def check_skill_md_size(skill_md_text):
    lines = skill_md_text.count("\n") + 1
    if lines > SKILL_MD_MAX_LINES:
        return [finding("warning", "size",
                        f"SKILL.md is {lines} lines (>{SKILL_MD_MAX_LINES}) — move detail to references/",
                        "SKILL.md")]
    return []


def check_imperative_density(body):
    body_no_code = re.sub(r"```.*?```", "", body, flags=re.S)
    hits = re.findall(r"\b(?:ALWAYS|NEVER|MUST)\b", body_no_code)
    if len(hits) > IMPERATIVE_MAX:
        return [finding("warning", "imperatives",
                        f"{len(hits)} uppercase ALWAYS/NEVER/MUST (>{IMPERATIVE_MAX}) — "
                        "explain the why instead of stacking rigid rules", "SKILL.md")]
    return []


def check_reference_tocs(skill_dir):
    out = []
    refs_dir = os.path.join(skill_dir, "references")
    if not os.path.isdir(refs_dir):
        return out
    for path in sorted(iter_bundle_files(refs_dir)):
        if not path.endswith(".md"):
            continue
        try:
            text = _read(path)
        except OSError:
            continue
        lines = text.splitlines()
        if len(lines) <= REFERENCE_MAX_LINES:
            continue
        head = "\n".join(lines[:60])
        has_toc = bool(re.search(r"(?im)^#{1,3}\s+(table of contents|contents)\b", head)) \
            or head.count("\n- [") >= 3
        if not has_toc:
            rel = os.path.relpath(path, skill_dir)
            out.append(finding("warning", "reference-toc",
                               f"{rel} is {len(lines)} lines (>{REFERENCE_MAX_LINES}) without a TOC",
                               rel))
    return out


# ---------------------------------------------------------------------------
# Overfitting: identifiers shared by evals/ and SKILL.md
# ---------------------------------------------------------------------------

IDENT_RE = re.compile(
    r"\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+\b"      # CamelCase
    r"|\b[a-z][a-z0-9]*_[a-z0-9_]{2,}\b"          # snake_case
    r"|\b[A-Za-z0-9_.-]+/[A-Za-z0-9_./-]{3,}\b"   # path-like
)
# Vocabulary that legitimately appears on both sides of the eval boundary.
IDENT_STOPLIST = {
    "skill_name", "should_trigger", "output_dir", "expected_output",
    "evals/trigger.json", "evals/functional.json", "evals/fixtures",
    "skill.md", "readme.md",
}
OVERFIT_REPORT_CAP = 10


def _ident_stoplist_for(skill_dir):
    stop = {s.lower() for s in IDENT_STOPLIST}
    name = os.path.basename(os.path.normpath(skill_dir))
    stop.add(name.lower())
    stop.update(part.lower() for part in name.split("-"))
    return stop


def check_overfitting(skill_dir, skill_md_text):
    evals_dir = os.path.join(skill_dir, "evals")
    if not os.path.isdir(evals_dir):
        return []
    stop = _ident_stoplist_for(skill_dir)
    # identifier -> first (file, line) seen in evals/
    candidates = {}
    for path in sorted(iter_bundle_files(evals_dir)):
        if os.path.splitext(path)[1].lower() not in TEXT_EXTS:
            continue
        rel = os.path.relpath(path, skill_dir)
        try:
            text = _read(path, errors="ignore")
        except OSError:
            continue
        for m in IDENT_RE.finditer(text):
            token = m.group(0)
            if token.lower() in stop or token.lower().startswith(("evals/", "fixtures/")):
                continue
            candidates.setdefault(token, (rel, text.count("\n", 0, m.start()) + 1))

    out = []
    for token, (eval_file, eval_line) in sorted(candidates.items()):
        m = re.search(re.escape(token), skill_md_text)
        if not m:
            continue
        md_line = skill_md_text.count("\n", 0, m.start()) + 1
        out.append(finding("warning", "overfit",
                           f"'{token}' appears in {eval_file}:{eval_line} and SKILL.md:{md_line} — "
                           "the skill may be tuned to its own eval",
                           eval_file, eval_line))
        if len(out) >= OVERFIT_REPORT_CAP:
            out.append(finding("warning", "overfit",
                               f"more shared identifiers omitted (cap {OVERFIT_REPORT_CAP})"))
            break
    return out


# ---------------------------------------------------------------------------
# Playbook overfitting: a references/playbook.md lesson must not reference an
# identifier that appears in evals/ (the self-improvement loop would be tuning
# the skill to its own held-out tests). Reuses the eval-identifier extraction.
# ---------------------------------------------------------------------------

def check_playbook_overfit(skill_dir):
    pb = os.path.join(skill_dir, "references", "playbook.md")
    evals_dir = os.path.join(skill_dir, "evals")
    if not (os.path.isfile(pb) and os.path.isdir(evals_dir)):
        return []
    try:
        pb_text = _read(pb, errors="ignore")
    except OSError:
        return []
    stop = _ident_stoplist_for(skill_dir)
    candidates = {}
    for path in sorted(iter_bundle_files(evals_dir)):
        if os.path.splitext(path)[1].lower() not in TEXT_EXTS:
            continue
        rel = os.path.relpath(path, skill_dir)
        try:
            text = _read(path, errors="ignore")
        except OSError:
            continue
        for m in IDENT_RE.finditer(text):
            token = m.group(0)
            if token.lower() in stop or token.lower().startswith(("evals/", "fixtures/")):
                continue
            candidates.setdefault(token, (rel, text.count("\n", 0, m.start()) + 1))
    out = []
    for token, (eval_file, eval_line) in sorted(candidates.items()):
        m = re.search(re.escape(token), pb_text)
        if not m:
            continue
        pb_line = pb_text.count("\n", 0, m.start()) + 1
        out.append(finding("error", "playbook-overfit",
                           f"'{token}' appears in {eval_file}:{eval_line} and references/playbook.md:{pb_line} — "
                           "a playbook lesson must not reference an eval identifier",
                           "references/playbook.md", pb_line))
        if len(out) >= OVERFIT_REPORT_CAP:
            break
    return out


# ---------------------------------------------------------------------------
# Description quality / structure / style
# (the best-practices checklist §1-§3, merged from the former
# scripts/lint_skill.py so there is a single skill linter)
# ---------------------------------------------------------------------------

PUSHY_PATTERNS = [
    r"use it whenever", r"use it any time", r"trigger\s*:", r"trigger when",
    r"even if (just|loosely|phrased|the user|they)", r"even loosely",
]
SCOPE_LIMIT_PATTERNS = [r"\bnot for\b", r"\bskip\b", r"\bdo not use\b", r"\bdon't use\b"]
WHEN_PATTERNS = [r"\bwhen\b", r"\btrigger\b", r"\buse it\b", r"\buse this\b"]


def check_description_quality(desc):
    if not desc:
        return []
    out = []
    low = desc.lower()
    if not any(re.search(p, low) for p in WHEN_PATTERNS):
        out.append(finding("warning", "description-when",
                           "no *when-to-use* framing — say WHEN to trigger, not HOW to run",
                           "SKILL.md", 1))
    if not any(re.search(p, low) for p in PUSHY_PATTERNS):
        out.append(finding("warning", "description-trigger",
                           'missing pushy closure (e.g. "use it whenever ...")', "SKILL.md", 1))
    if not any(re.search(p, low) for p in SCOPE_LIMIT_PATTERNS):
        out.append(finding("warning", "description-scope",
                           'missing scope limit (e.g. "Not for X — that\'s Y")', "SKILL.md", 1))
    return out


def check_extra_skill_md(skill_dir):
    out = []
    for root, dirnames, files in os.walk(skill_dir):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and not d.startswith(".")]
        if root == skill_dir:
            continue
        if "SKILL.md" in files:
            rel = os.path.relpath(os.path.join(root, "SKILL.md"), skill_dir)
            out.append(finding("warning", "structure",
                               f"extra SKILL.md at {rel} — only one SKILL.md per skill "
                               "(move to references/)", rel))
    return out


def check_scripts_delegation(skill_dir, body):
    scripts_dir = os.path.join(skill_dir, "scripts")
    if not os.path.isdir(scripts_dir):
        return []
    # `_`-prefixed modules (e.g. _lib.mjs) are internal helpers imported by the
    # other scripts, not entry points the body invokes — exclude them.
    scripts = [
        f for f in os.listdir(scripts_dir)
        if os.path.isfile(os.path.join(scripts_dir, f))
        and not f.startswith(".") and not f.startswith("_")
    ]
    if not scripts:
        return []
    body_low = body.lower()
    unused = [s for s in scripts if s.lower() not in body_low]
    if not unused:
        return []
    return [finding("warning", "scripts-delegation",
                    f"scripts/ present but body never points to: {', '.join(unused)}",
                    "SKILL.md")]


NON_IMPERATIVE_PATTERNS = [
    r"\bthe user should\b", r"\bthe user must\b", r"\byou should probably\b",
]


def check_imperative_phrasing(body):
    low = body.lower()
    hits = []
    for pat in NON_IMPERATIVE_PATTERNS:
        for m in re.finditer(pat, low):
            line = low.count("\n", 0, m.start()) + 1
            hits.append((line, m.group(0)))
    if not hits:
        return []
    shown = ", ".join(f"L{ln}:'{txt}'" for ln, txt in hits[:3])
    more = f" (+{len(hits) - 3} more)" if len(hits) > 3 else ""
    return [finding("warning", "imperative-phrasing",
                    f"non-imperative phrasing — {shown}{more}", "SKILL.md")]


def check_examples(body):
    if "```" in body or re.search(r"(?im)^#{1,4}\s+(example|examples)\b", body):
        return []
    return [finding("warning", "examples",
                    "no examples or fenced code blocks — add at least one Input/Output anchor",
                    "SKILL.md")]


# ---------------------------------------------------------------------------
# Language: skills must be authored in English (hard error)
# ---------------------------------------------------------------------------

# Spanish-only markers: characters extremely unlikely in English prose plus a
# small list of common Spanish words we'd never write in English.
SPANISH_CHAR_RE = re.compile(r"[ñÑ¿¡]")
SPANISH_WORD_RE = re.compile(
    r"\b("
    r"para|pero|porque|cuando|cómo|como|donde|dónde|"
    r"siempre|nunca|también|tambien|aunque|"
    r"debe|debes|deber[áa]|deber[íi]a|tiene que|"
    r"usuario|usuaria|"
    r"úsala|úsalo|usala|usalo|"
    r"este|esta|estos|estas|"
    r"acción|accion|acciones|"
    r"módulo|modulo|módulos|modulos|"
    r"flujo|flujos|paso|pasos|proyecto|proyectos"
    r")\b",
    re.IGNORECASE,
)


def _strip_code(text):
    # Drop content where Spanish tokens are legitimate references (not prose):
    # fenced/inline code, markdown emphasis (proper-noun labels), quoted strings,
    # and blockquote lines (verbatim operator-facing dialogue). Newlines are
    # preserved so reported line numbers stay correct.
    def blank(m):
        return re.sub(r"[^\n]", " ", m.group(0))
    text = re.sub(r"```.*?```", blank, text, flags=re.S)
    text = re.sub(r"`[^`]*`", blank, text)
    text = re.sub(r"\*\*[^*\n]+\*\*", blank, text)
    text = re.sub(r"(?<!\*)\*[^*\n]+\*(?!\*)", blank, text)
    text = re.sub(r"\"[^\"\n]+\"", blank, text)
    text = re.sub(r"(?m)^[ \t]*>.*$", blank, text)
    return text


def _spanish_hits(text):
    text = _strip_code(text)
    hits = []
    for rx in (SPANISH_CHAR_RE, SPANISH_WORD_RE):
        for m in rx.finditer(text):
            line = text.count("\n", 0, m.start()) + 1
            hits.append((line, m.group(0)))
    return hits


def check_english_only(fm_text, body):
    out = []
    fm_hits = _spanish_hits(fm_text or "")
    if fm_hits:
        shown = ", ".join(f"'{t}'" for _, t in fm_hits[:3])
        more = f" (+{len(fm_hits) - 3} more)" if len(fm_hits) > 3 else ""
        out.append(finding("error", "language",
                           f"frontmatter contains non-English content — {shown}{more}",
                           "SKILL.md", 1))
    body_hits = _spanish_hits(body or "")
    if body_hits:
        shown = ", ".join(f"L{ln}:'{t}'" for ln, t in body_hits[:3])
        more = f" (+{len(body_hits) - 3} more)" if len(body_hits) > 3 else ""
        out.append(finding("error", "language",
                           f"body contains non-English content — {shown}{more}",
                           "SKILL.md", body_hits[0][0]))
    return out


# ---------------------------------------------------------------------------
# Orchestration
# ---------------------------------------------------------------------------

def lint_skill(skill_dir, compilers, lint_policy=None):
    lint_policy = lint_policy or {}
    skill_md = os.path.join(skill_dir, "SKILL.md")
    if not os.path.isfile(skill_md):
        return [finding("error", "structure", "no SKILL.md in skill directory")]
    text = _read(skill_md)
    fm, body, fm_error = parse_frontmatter(text)
    fm_match = FRONTMATTER_RE.match(text)
    raw_fm = fm_match.group(1) if fm_match else ""
    desc = fm.get("description") if isinstance(fm, dict) else None
    desc = desc.strip() if isinstance(desc, str) else ""

    findings = []
    findings += check_frontmatter(skill_dir, fm or {}, fm_error,
                              lint_policy.get("description_max", DESCRIPTION_MAX))
    findings += check_referenced_paths(skill_dir, text)
    findings += check_scripts_compile(skill_dir, compilers)
    findings += check_secrets(skill_dir)
    findings += check_skill_md_size(text)
    findings += check_imperative_density(body)
    findings += check_reference_tocs(skill_dir)
    findings += check_overfitting(skill_dir, text)
    findings += check_playbook_overfit(skill_dir)
    findings += check_description_quality(desc)
    findings += check_extra_skill_md(skill_dir)
    findings += check_scripts_delegation(skill_dir, body)
    findings += check_imperative_phrasing(body)
    findings += check_examples(body)
    findings += check_english_only(raw_fm, body)
    return findings


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("skills", nargs="*", help="skill directories (default: discover all under skills/)")
    ap.add_argument("--config", default=None, help="path to skills.config.yml")
    ap.add_argument("--json", action="store_true", help="machine-readable output for CI")
    ap.add_argument("--strict", action="store_true", help="treat warnings as failures")
    args = ap.parse_args(argv)

    config = load_config(args.config)
    targets = args.skills or discover_skills()
    if not targets:
        print("no skills found", file=sys.stderr)
        return 2

    report = {}
    for skill_dir in targets:
        name = os.path.basename(os.path.normpath(skill_dir))
        report[name] = lint_skill(skill_dir, config["compilers"], config.get("lint"))

    errors = sum(1 for fs in report.values() for f in fs if f["level"] == "error")
    warnings = sum(1 for fs in report.values() for f in fs if f["level"] == "warning")

    if args.json:
        print(json.dumps({
            "skills": report,
            "summary": {"skills": len(report), "errors": errors, "warnings": warnings},
        }, indent=2))
    else:
        for name, fs in report.items():
            errs = [f for f in fs if f["level"] == "error"]
            warns = [f for f in fs if f["level"] == "warning"]
            status = "FAIL" if errs else ("WARN" if warns else "PASS")
            print(f"{status:5} {name}")
            for f in errs + warns:
                mark = "✗" if f["level"] == "error" else "·"
                loc = f":{f['line']}" if f.get("line") else ""
                src = f" [{f['file']}{loc}]" if f.get("file") else ""
                print(f"      {mark} {f['check']}: {f['message']}{src}")
        print(f"\n{len(report)} skills — {errors} errors, {warnings} warnings")

    return 1 if errors or (args.strict and warnings) else 0


if __name__ == "__main__":
    sys.exit(main())
