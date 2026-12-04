#!/usr/bin/env node
// THE GUARD: what a fixer's commit may not do. Run by the `finish` job of the
// conflict fixer and the auto-fixer — a job that never runs the PR's code —
// on the commit the fixer produced, before anything is pushed.
//
//   node guard.mjs fix       --from <pr head> --to <fix commit> --base <merge base> --config <config.json>
//   node guard.mjs conflicts --head <pr head> --auto <git's merge, markers and all> --to <fix commit>
//                            --conflicted <file> --config <config.json>
// Prints nothing and exits 0 when the commit may be pushed; prints one reason
// per line and exits 1 otherwise. Run inside a git checkout holding all commits.

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { BUILTIN_NEVER, loadConfig, neverHit } from './config.mjs';
import { matchesAny } from './glob.mjs';
import { git } from './lib.mjs';

export const TEST_GLOBS = ['test/**', 'tests/**', '**/__tests__/**', '**/*.test.*', '**/*.spec.*', '**/test_*.py', '**/*_test.py', '**/*_test.go', 'spec/**'];
const ASSERT = /\b(expect|assert\w*|should|t\.(is|ok|true|false|deepEqual|equal|throws)|require\.\w+)\s*[.(]/g;
const SKIP = /\b(it|test|describe|context)\.(skip|only|todo)\b|\bx(it|describe|test)\s*\(|@pytest\.mark\.(skip|xfail)|\bt\.Skip\(|@unittest\.skip|\.skip\s*\(/;

export const isTest = (f) => matchesAny(f, TEST_GLOBS);
const count = (s, re) => (String(s ?? '').match(re) ?? []).length;

/**
 * Does a change weaken the tests? Pure.
 * @param {{path: string, status: string, before: string|null, after: string|null}[]} changes
 * @returns {string[]} reasons
 */
export function weakensTests(changes) {
  const out = [];
  for (const c of changes) {
    if (!isTest(c.path)) continue;
    if (c.status === 'D') { out.push(`${c.path}: deletes a test file`); continue; }
    if (count(c.after, ASSERT) < count(c.before, ASSERT)) out.push(`${c.path}: removes assertions (${count(c.before, ASSERT)} → ${count(c.after, ASSERT)})`);
    const skipsBefore = count(c.before, new RegExp(SKIP.source, 'g'));
    const skipsAfter = count(c.after, new RegExp(SKIP.source, 'g'));
    if (skipsAfter > skipsBefore) out.push(`${c.path}: skips or narrows tests (.skip / .only / xit / skip marks)`);
  }
  return out;
}

/**
 * The fixer may not change a never-list file — except a file the PR itself
 * added, when the rule is the repo's own (the built-ins hold always). Pure.
 */
export function neverReasons(changed, prAdded, config) {
  const added = new Set(prAdded);
  const out = [];
  for (const f of changed) {
    const builtin = neverHit([f], { never: [] });
    if (builtin) { out.push(`${f}: ${builtin.reason} — the fixer may never change it`); continue; }
    const own = neverHit([f], config);
    if (own && !added.has(f)) out.push(`${f}: ${own.reason} — the fixer may not change it`);
  }
  return out;
}

const MARKERS = /^(<{7}|={7}|>{7}|\|{7})( |$)/m;

/**
 * frozen_ordered: files the PR adds to that directory must sort after every
 * one already on the default branch (a migration that runs before main's newest
 * would run out of order, or never). Pure.
 */
export function frozenReasons(prAdded, onMain, frozen) {
  if (!frozen) return [];
  const re = new RegExp(frozen.pattern);
  const name = (f) => f.slice(frozen.dir.length + 1).split('/')[0];
  const inDir = (f) => f.startsWith(frozen.dir + '/') && re.test(name(f));
  const newest = onMain.filter(inDir).map(name).sort().pop();
  if (!newest) return [];
  return [...new Set(prAdded.filter(inDir).map(name))].filter((n) => n <= newest && !onMain.some((f) => inDir(f) && name(f) === n))
    .map((n) => `${frozen.dir}/${n} sorts before ${newest}, already on the default branch: rename it to sort after it`);
}

/** Conflict-fix checks. Pure. */
export function conflictReasons({ changedFromAuto, conflicted, markersLeft, conflictedNever, workflowsChanged, frozen = [] }) {
  const out = [...frozen];
  const allowed = new Set(conflicted);
  for (const f of changedFromAuto) if (!allowed.has(f)) out.push(`${f}: changed, but it had no conflict`);
  for (const f of markersLeft) out.push(`${f}: a conflict marker is left`);
  for (const h of conflictedNever) out.push(`${h.file}: ${h.reason} — a person resolves this conflict`);
  if (workflowsChanged.length) out.push(`main changed workflow files (${workflowsChanged.join(', ')}), which the bot's token may not push: merge main into this branch yourself`);
  return out;
}

function show(rev, path) { try { return git('show', `${rev}:${path}`); } catch { return null; } }
// -z: NUL-separated and never quoted, so a path with unusual characters is read
// as itself (a quoted path would slip past the never-list and the test checks).
export function parseNameStatusZ(out) {
  const parts = String(out).split('\0');
  const res = [];
  for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i]) res.push({ status: parts[i][0], path: parts[i + 1] });
  return res;
}
function nameStatus(a, b) { return parseNameStatusZ(git('diff', '-z', '--name-status', '--no-renames', a, b)); }

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (k) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : ''; };
  const config = loadConfig(JSON.parse(readFileSync(arg('config'), 'utf8') || 'null')).config;
  const mode = process.argv[2];
  let reasons = [];
  if (mode === 'fix') {
    const from = arg('from'), to = arg('to'), base = arg('base');
    const changes = nameStatus(from, to).map((c) => ({ ...c, before: show(from, c.path), after: show(to, c.path) }));
    const prAdded = nameStatus(base, from).filter((c) => c.status === 'A').map((c) => c.path);
    reasons = [...neverReasons(changes.map((c) => c.path), prAdded, config), ...weakensTests(changes)];
    if (changes.length === 0) reasons.push('the fix changed nothing');
  } else if (mode === 'conflicts') {
    const head = arg('head'), auto = arg('auto'), to = arg('to');
    const conflicted = readFileSync(arg('conflicted'), 'utf8').split('\n').filter(Boolean);
    const changedFromAuto = nameStatus(auto, to).map((c) => c.path);
    const markersLeft = conflicted.filter((f) => MARKERS.test(show(to, f) ?? ''));
    const conflictedNever = conflicted.map((f) => neverHit([f], config)).filter(Boolean);
    const workflowsChanged = nameStatus(head, to).map((c) => c.path).filter((p) => p.startsWith('.github/workflows/'));
    const main = arg('main');
    const base = git('merge-base', head, main);
    const prAdded = nameStatus(base, head).filter((c) => c.status === 'A').map((c) => c.path);
    const onMain = config.frozen_ordered ? git('ls-tree', '-r', '--name-only', main, '--', config.frozen_ordered.dir).split('\n').filter(Boolean) : [];
    const frozen = frozenReasons(prAdded, onMain, config.frozen_ordered);
    reasons = conflictReasons({ changedFromAuto, conflicted, markersLeft, conflictedNever, workflowsChanged, frozen });
    // A resolved test file keeps every assertion of BOTH sides, and adds no skip.
    const tests = conflicted.filter(isTest);
    for (const side of [head, main]) {
      reasons.push(...weakensTests(tests.map((f) => ({ path: f, status: show(to, f) == null ? 'D' : 'M', before: show(side, f), after: show(to, f) }))));
    }
    reasons = [...new Set(reasons)];
  } else { console.error('usage: guard.mjs fix|conflicts …'); process.exit(2); }
  if (reasons.length) { console.log(reasons.join('\n')); process.exit(1); }
}

export { BUILTIN_NEVER };
