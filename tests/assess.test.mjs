import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assess, checkState } from '../scripts/assess.mjs';
import { loadConfig } from '../scripts/config.mjs';

const H = (c) => c.repeat(40);
const NOW = Date.parse('2026-12-04T12:00:00Z');
const cfg = (over = {}) => loadConfig({ required_checks: ['build', 'test'], ci_workflow: 'ci.yml', ...over }).config;
const green = [{ name: 'build', state: 'SUCCESS' }, { name: 'test', state: 'SUCCESS' }];
const pr = (over = {}) => ({ number: 7, title: 't', head: H('a'), draft: false, baseRef: 'main', isFork: false, labels: [], files: ['src/a.js'], mergeable: 'MERGEABLE', checks: green, additions: 10, deletions: 2, ...over });
const noRecs = { verdict: null, approval: null, lastFull: null, latestVerdict: null, failStreak: 0, fixes: [] };
const ctx = (over = {}) => ({ config: cfg(), defaultBranch: 'main', mainSha: H('m'), records: noRecs, sent: { review: [], conflicts: [], fix: [], fixAttempts: 0 }, budgetLeft: { reviews: 20, conflict_fixes: 5, auto_fixes: 4 }, ticks: {}, now: NOW, ...over });
const verdict = (data, head = H('a')) => ({ kind: 'verdict', data: { head, run: '1', found: 0, fixed: 0, open: 0, tier: 2, mode: 'full', ...data } });

test('checkState: required checks only; missing is pending; any failure is red', () => {
  assert.equal(checkState(green, ['build', 'test']).state, 'green');
  assert.equal(checkState([green[0]], ['build', 'test']).state, 'pending');
  assert.equal(checkState([...green, { name: 'lint', state: 'FAILURE' }], ['build', 'test']).state, 'green', 'a check nobody required does not block');
  assert.deepEqual(checkState([green[0], { name: 'test', state: 'FAILURE' }], ['build', 'test']).failing, ['test']);
  assert.equal(checkState([{ name: 'build', state: 'FAILURE' }, { name: 'build', state: 'SUCCESS' }, green[1]], ['build', 'test']).state, 'green', 'a re-run that passed wins');
  assert.equal(checkState([], []).state, 'green');
});

test('drafts, forks, holds and other bases are never acted on', () => {
  assert.equal(assess(pr({ draft: true }), ctx()).status, 'draft');
  assert.equal(assess(pr({ isFork: true }), ctx()).action, undefined);
  assert.equal(assess(pr({ labels: ['hold'] }), ctx()).status, 'held');
  assert.equal(assess(pr({ baseRef: 'dev' }), ctx()).status, 'ignored');
  assert.equal(assess(pr({ labels: ['needs-decision'] }), ctx()).needsYou, true);
});

test('green with no verdict is sent for review; pending waits', () => {
  const a = assess(pr(), ctx());
  assert.equal(a.action.type, 'review');
  assert.equal(a.action.mode, 'full');
  assert.equal(assess(pr({ checks: [green[0]] }), ctx()).action, undefined);
  assert.equal(assess(pr({ files: ['README.md'] }), ctx()).ready, true, 'docs only needs no review');
});

test('a review in flight is not sent twice; a lost one is resent once, then a person', () => {
  const sentAt = (mins) => ({ review: [{ head: H('a'), at: new Date(NOW - mins * 60000).toISOString() }], conflicts: [], fix: [], fixAttempts: 0 });
  assert.equal(assess(pr(), ctx({ sent: sentAt(10) })).status, 'reviewing');
  assert.equal(assess(pr(), ctx({ sent: sentAt(10) })).action, undefined);
  assert.equal(assess(pr(), ctx({ sent: sentAt(120) })).action.type, 'review');
  const twice = { ...sentAt(120), review: [...sentAt(200).review, ...sentAt(120).review] };
  assert.equal(assess(pr(), ctx({ sent: twice })).needsYou, true);
});

test('budget spent: a person is told, nothing is sent', () => {
  const a = assess(pr(), ctx({ budgetLeft: { reviews: 0, conflict_fixes: 5, auto_fixes: 4 } }));
  assert.equal(a.action, undefined);
  assert.match(a.why, /budget/);
});

test('PASS at Tier 2 waits for approve; Tier 1 boards; the approval must be at this head', () => {
  const rec2 = { ...noRecs, verdict: verdict({ verdict: 'PASS', tier: 2 }), latestVerdict: verdict({ verdict: 'PASS', tier: 2 }) };
  assert.equal(assess(pr(), ctx({ records: rec2 })).status, 'approve');
  const approved = { ...rec2, approval: { kind: 'approval', data: { head: H('a'), by: 'k', run: '1' } } };
  assert.equal(assess(pr(), ctx({ records: approved })).ready, true);
  const t1 = { ...noRecs, verdict: verdict({ verdict: 'PASS', tier: 1 }), latestVerdict: verdict({ verdict: 'PASS', tier: 1 }) };
  assert.equal(assess(pr({ files: ['tests/a.test.js'] }), ctx({ records: t1 })).ready, true);
  // A reviewer saying Tier 1 does not lower a source change below the floor.
  assert.equal(assess(pr(), ctx({ records: t1 })).status, 'approve');
  // require_approval: false → a Tier 2 PASS boards alone…
  assert.equal(assess(pr(), ctx({ records: rec2, config: cfg({ require_approval: false }) })).ready, true);
  // …except on the never-list, which always needs a person.
  assert.equal(assess(pr({ files: ['src/a.js', 'package-lock.json'] }), ctx({ records: rec2, config: cfg({ require_approval: false }) })).status, 'approve');
});

test('workflow changes are never merged by the bot', () => {
  const rec = { ...noRecs, verdict: verdict({ verdict: 'PASS' }), latestVerdict: verdict({ verdict: 'PASS' }), approval: { kind: 'approval', data: { head: H('a'), by: 'k', run: '1' } } };
  const a = assess(pr({ files: ['.github/workflows/ci.yml'] }), ctx({ records: rec }));
  assert.equal(a.status, 'merge-yourself');
  assert.equal(a.ready, false);
});

test('a FAIL goes to the auto-fixer only when asked (on_request) or automatic, twice at most', () => {
  const fail = { ...noRecs, verdict: verdict({ verdict: 'FAIL', open: 1 }), latestVerdict: verdict({ verdict: 'FAIL', open: 1 }), failStreak: 1 };
  assert.equal(assess(pr(), ctx({ records: fail })).action, undefined);
  assert.equal(assess(pr(), ctx({ records: fail, ticks: { fixIt: true } })).action.kind, 'review');
  const auto = cfg({ auto_fix: 'automatic' });
  assert.equal(assess(pr(), ctx({ records: fail, config: auto })).action.type, 'fix');
  assert.equal(assess(pr(), ctx({ records: fail, config: auto, sent: { review: [], conflicts: [], fix: [], fixAttempts: 2 } })).needsYou, true);
  // Every file on the never-list: the fixer could not change any of them.
  assert.match(assess(pr({ files: ['.github/workflows/ci.yml'], checks: [green[0], { name: 'test', state: 'FAILURE' }] }), ctx({ config: auto })).why, /never-list/);
});

test('a refused fix is shown with its reason and not resent', () => {
  const sent = { review: [], conflicts: [], fix: [{ head: H('a'), at: new Date(NOW - 60000).toISOString() }], fixAttempts: 1 };
  const red = pr({ checks: [green[0], { name: 'test', state: 'FAILURE' }] });
  const recs = { ...noRecs, fixes: [{ kind: 'fix', data: { head: H('a'), kind: 'check', result: 'refused', reason: 'removes assertions', run: '1' } }] };
  const a = assess(red, ctx({ config: cfg({ auto_fix: 'automatic' }), sent, records: recs }));
  assert.equal(a.needsYou, true);
  assert.match(a.why, /removes assertions/);
});

test('three failed reviews in a row stop automatic reviews', () => {
  const recs = { ...noRecs, failStreak: 3, latestVerdict: verdict({ verdict: 'FAIL', open: 1 }, H('z')) };
  assert.equal(assess(pr(), ctx({ records: recs })).needsYou, true);
  assert.equal(assess(pr(), ctx({ records: recs, ticks: { reviewAgain: true } })).action.type, 'review');
});

test('delta review after a clean PASS at an older head; never after a FAIL', () => {
  const pass = verdict({ verdict: 'PASS' }, H('b'));
  const a = assess(pr(), ctx({ records: { ...noRecs, latestVerdict: pass, lastFull: pass } }));
  assert.equal(a.action.mode, 'delta');
  assert.equal(a.action.base, H('b'));
  assert.equal(a.action.cost, 0.25);
  const deltaPass = verdict({ verdict: 'PASS', mode: 'delta', base: H('c') }, H('b'));
  assert.equal(assess(pr(), ctx({ records: { ...noRecs, latestVerdict: deltaPass } })).action.base, H('c'), 'deltas never chain');
  const failed = verdict({ verdict: 'FAIL', open: 1 }, H('b'));
  assert.equal(assess(pr(), ctx({ records: { ...noRecs, latestVerdict: failed, failStreak: 1 } })).action.mode, 'full');
  assert.equal(assess(pr(), ctx({ records: { ...noRecs, latestVerdict: pass }, ticks: { reviewAgain: true } })).action.mode, 'full', 'review again is always full');
});

test('conflicts: sent once per head per main, three tries, refused shown', () => {
  const c = pr({ mergeable: 'CONFLICTING' });
  const a = assess(c, ctx());
  assert.equal(a.action.type, 'conflicts');
  assert.equal(a.action.key, `${H('a')}@${H('m')}`);
  const sent = { review: [], conflicts: [{ key: `${H('a')}@${H('m')}`, at: new Date(NOW - 60000).toISOString() }], fix: [], fixAttempts: 0 };
  assert.equal(assess(c, ctx({ sent })).action, undefined);
  assert.equal(assess(c, ctx({ sent, mainSha: H('n') })).action.type, 'conflicts', 'a newer main is a new merge');
  const three = { ...sent, conflicts: ['m', 'n', 'o'].map((x) => ({ key: `${H('a')}@${H(x)}`, at: '2026-01-01T00:00:00Z' })) };
  assert.equal(assess(c, ctx({ sent: three, mainSha: H('p') })).needsYou, true);
  assert.equal(assess(c, ctx({ config: cfg({ conflict_fix: 'off' }) })).needsYou, true);
  assert.equal(assess(c, ctx({ config: cfg({ conflict_fix: 'on_request' }), ticks: { fixIt: true } })).action.type, 'conflicts');
});

test('too large even in pieces goes to a person', () => {
  const big = pr({ files: Array.from({ length: 300 }, (_, i) => `src/f${i}.js`) });
  assert.equal(assess(big, ctx()).needsYou, true);
});

test('checkState: with no required checks, every check present must pass', async () => {
  const { checkState } = await import('../scripts/assess.mjs');
  assert.equal(checkState([], []).state, 'green');
  assert.equal(checkState([{ name: 'a', state: 'SUCCESS' }, { name: 'b', state: 'IN_PROGRESS' }], []).state, 'pending');
  assert.equal(checkState([{ name: 'a', state: 'FAILURE' }], []).state, 'red');
  assert.equal(checkState([{ name: 'a', state: 'ACTION_REQUIRED' }], []).state, 'pending');
});
