import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matches } from '../scripts/glob.mjs';
import { loadConfig, neverHit, tierFloor } from '../scripts/config.mjs';
import { parseMarker, marker, recordsFrom, summarize, isTrustedRun } from '../scripts/markers.mjs';
import { pickBatch, split, statusesToMirror } from '../scripts/train.mjs';
import { plan, pieceDiff, combine } from '../scripts/pieces.mjs';
import { decide } from '../scripts/delta.mjs';

const H = (c) => c.repeat(40);

test('glob: ** spans directories, * stays in one', () => {
  assert.ok(matches('a/b/c.md', '**/*.md'));
  assert.ok(matches('c.md', '**/*.md'));
  assert.ok(matches('.github/workflows/x.yml', '.github/**'));
  assert.ok(!matches('src/a/b.ts', 'src/*.ts'));
  assert.ok(matches('src/b.ts', 'src/*.ts'));
  assert.ok(matches('db/migrations/001_x.sql', 'db/migrations/**'));
  assert.ok(matches('a.test.ts', '**/*.{test,spec}.ts'));
  assert.ok(!matches('a.md.txt', '**/*.md'));
});

test('config: defaults, unknown keys, missing file', () => {
  const none = loadConfig(null);
  assert.equal(none.config.require_approval, true);
  assert.match(none.problems.join(), /no mergebot\.yml/);
  const c = loadConfig({ required_checks: 'build', budgets: { reviews: 5 }, nonsense: 1, review: { model: 'm' } });
  assert.deepEqual(c.config.required_checks, ['build']);
  assert.equal(c.config.budgets.reviews, 5);
  assert.equal(c.config.budgets.auto_fixes, 4);
  assert.equal(c.config.review.model, 'm');
  assert.equal(c.config.review.max_turns, 60);
  assert.match(c.problems.join(), /unknown setting `nonsense`/);
  assert.equal(loadConfig({ require_approval: false }).config.require_approval, false);
  assert.equal(loadConfig({ require_approval: 'no' }).config.require_approval, true, 'only an explicit false turns it off');
});

test('never-list: built-ins always, plus the repo\'s own', () => {
  const { config } = loadConfig({ never: [{ reason: 'touches money', paths: ['src/billing/**'] }] });
  assert.equal(neverHit(['src/a.ts', '.github/workflows/ci.yml'], config).reason, 'changes CI or GitHub settings');
  assert.equal(neverHit(['package-lock.json'], config).reason, 'changes dependencies (a lockfile)');
  assert.equal(neverHit(['mergebot.yml'], config).file, 'mergebot.yml');
  assert.equal(neverHit(['src/billing/pay.ts'], config).reason, 'touches money');
  assert.equal(neverHit(['src/a.ts'], config), null);
  // A bad rule is reported, not silently matched against everything.
  assert.match(loadConfig({ never: [{ reason: 'x' }] }).problems.join(), /never\[0\] needs `paths`/);
});

test('tier floor: docs only 0, tests and docs 1, anything else 2', () => {
  const { config } = loadConfig({});
  assert.equal(tierFloor(['README.md', 'docs/a.md'], config), 0);
  assert.equal(tierFloor(['tests/a.test.js', 'README.md'], config), 1);
  assert.equal(tierFloor(['src/a.js', 'tests/a.test.js'], config), 2);
  assert.equal(tierFloor([], config), 2, 'no files is never low risk');
});

test('markers: round trip, and nothing forged by text or an untrusted run', () => {
  const body = `${marker('verdict', { head: H('a'), verdict: 'PASS', tier: 2, open: 0, run: '7' })}\nwords`;
  assert.equal(parseMarker(body).data.verdict, 'PASS');
  assert.equal(parseMarker(`x\n${body}`), null, 'the marker must be the first line');
  assert.equal(parseMarker('<!-- mergebot:verdict {"head":"abc","run":"1"} -->'), null, 'a short sha is refused');
  const recs = recordsFrom([{ body, created_at: 't', html_url: 'u' }, { body: body.replace('"7"', '"8"'), created_at: 't', html_url: 'u' }], (id) => id === '7');
  assert.equal(recs.length, 1);
  // A note cannot close the comment early.
  assert.ok(!marker('fix', { head: H('a'), reason: 'a --> b', run: '1' }).slice(4, -4).includes('-->'));
});

test('trusted run: only mergebot.yml on the default branch, never a pull_request run', () => {
  const run = { path: '.github/workflows/mergebot.yml', head_branch: 'main', event: 'workflow_dispatch' };
  assert.ok(isTrustedRun(run, 'main'));
  assert.ok(!isTrustedRun({ ...run, head_branch: 'feature' }, 'main'));
  assert.ok(!isTrustedRun({ ...run, event: 'pull_request' }, 'main'));
  assert.ok(!isTrustedRun({ ...run, event: 'pull_request_target' }, 'main'));
  assert.ok(!isTrustedRun({ ...run, path: '.github/workflows/evil.yml' }, 'main'));
});

test('summarize: verdict and approval at THIS head, the fail streak, the last full pass', () => {
  const r = (kind, head, data = {}) => ({ kind, data: { head, run: '1', ...data } });
  const recs = [
    r('verdict', H('a'), { verdict: 'PASS', open: 0, mode: 'full' }),
    r('approval', H('a'), { by: 'k' }),
    r('verdict', H('b'), { verdict: 'FAIL', open: 2 }),
    r('verdict', H('c'), { verdict: 'FAIL', open: 1 }),
  ];
  const s = summarize(recs, H('c'));
  assert.equal(s.verdict.data.verdict, 'FAIL');
  assert.equal(s.approval, null, 'an approval never carries over to a new head');
  assert.equal(s.failStreak, 2);
  assert.equal(s.lastFull.data.head, H('a'));
  assert.equal(summarize(recs, H('a')).approval.data.by, 'k');
});

test('train: urgent first, queue honoured, halving', () => {
  const ready = [{ number: 5, labels: [] }, { number: 3, labels: [] }, { number: 9, labels: ['urgent'] }];
  assert.deepEqual(pickBatch(ready, []).map((p) => p.number), [9, 3, 5]);
  const q = [[7], [3, 5]];
  assert.deepEqual(pickBatch(ready, q).map((p) => p.number), [3, 5], 'a queued batch whose PRs left is skipped');
  assert.deepEqual(q, [[3, 5]]);
  assert.deepEqual(split([1, 2, 3, 4, 5]), [[1, 2, 3], [4, 5]]);
  assert.deepEqual(split([1]), [[1]]);
});

test('pieces: one review when small, path-ordered pieces when large, one verdict', () => {
  const { config } = loadConfig({ review: { pieces: { split_files: 3, split_lines: 100, files: 2, lines: 50 } } });
  const p = config.review.pieces;
  assert.deepEqual(plan([{ filename: 'a', changes: 1 }], p), [['a']]);
  const files = ['d', 'a', 'c', 'b', 'e'].map((f) => ({ filename: f, changes: 10 }));
  assert.deepEqual(plan(files, p), [['a', 'b'], ['c', 'd'], ['e']]);
  const diff = 'diff --git a/a b/a\n+1\ndiff --git a/b b/b\n+2\ndiff --git a/c b/c\n+3\n';
  assert.equal(pieceDiff(diff, ['b']), 'diff --git a/b b/b\n+2\n');
  const ok = { verdict: 'PASS', tier: 1, found: 1, fixed: 1, open: 0, note: 'n' };
  assert.match(combine([ok, { ...ok, tier: 2 }], 2, H('a'), 'u', '1'), /Review: PASS\*\* · Tier 2/);
  assert.match(combine([ok, { ...ok, verdict: 'FAIL', open: 1 }], 2, H('a'), 'u', '1'), /Review: FAIL/);
  assert.match(combine([ok], 2, H('a'), 'u', '1'), /^<!-- mergebot:no-verdict /, 'a missing piece is no verdict, never a pass');
});

test('delta: any doubt is a full review', () => {
  const { config } = loadConfig({ review: { delta_max_lines: 100 } });
  const base = { ancestor: true, merges: 0, lines: 20, files: ['src/a.js'], config };
  assert.equal(decide(base).mode, 'delta');
  assert.equal(decide({ ...base, ancestor: false }).mode, 'full');
  assert.equal(decide({ ...base, merges: 1 }).mode, 'full');
  assert.equal(decide({ ...base, lines: 101 }).mode, 'full');
  assert.equal(decide({ ...base, files: ['src/a.js', '.github/workflows/ci.yml'] }).mode, 'full');
  assert.equal(decide({ ...base, files: [] }).mode, 'full');
});

test('train: only a required check that passed in the train run is restated as a status', () => {
  const runs = [
    { name: 'test', status: 'completed', conclusion: 'success', check_suite: { id: 7 }, html_url: 'a' },
    { name: 'lint', status: 'completed', conclusion: 'failure', check_suite: { id: 7 }, html_url: 'b' },
    { name: 'lint', status: 'completed', conclusion: 'success', check_suite: { id: 6 }, html_url: 'c' },
    { name: 'build', status: 'in_progress', conclusion: null, check_suite: { id: 7 } },
  ];
  assert.deepEqual(statusesToMirror(runs, 7, ['test', 'lint', 'build', 'docs']), [{ context: 'test', target_url: 'a' }]);
  assert.deepEqual(statusesToMirror(undefined, 7, ['test']), []);
});
