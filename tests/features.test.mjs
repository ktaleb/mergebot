import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assess, autoApprovable, autoApproveOn, checkState } from '../scripts/assess.mjs';
import { parseTicks, render, stepsFor } from '../scripts/board.mjs';
import { approveHead, parseCommand } from '../scripts/commands.mjs';
import { loadConfig } from '../scripts/config.mjs';
import { declaredDeps, dependencies } from '../scripts/deps.mjs';
import { jobIdOf, lostRunner } from '../scripts/rerun.mjs';
import { botStartedRuns, recheckSoon } from '../scripts/watch.mjs';
import { missingRequired, withCommitRuns } from '../scripts/commit-checks.mjs';

const H = (c) => c.repeat(40);
const NOW = Date.parse('2026-12-04T12:00:00Z');
const cfg = (over = {}) => loadConfig({ required_checks: ['build', 'test'], ci_workflow: 'ci.yml', ...over }).config;
const green = [{ name: 'build', state: 'SUCCESS' }, { name: 'test', state: 'SUCCESS' }];
const pr = (over = {}) => ({ number: 7, title: 't', head: H('a'), headRef: 'b7', body: '', commits: [H('a')], draft: false, baseRef: 'main', isFork: false, labels: [], files: ['src/a.js'], mergeable: 'MERGEABLE', checks: green, additions: 10, deletions: 2, ...over });
const noRecs = { verdict: null, approval: null, lastFull: null, latestVerdict: null, failStreak: 0, fixes: [] };
const ctx = (over = {}) => ({ config: cfg(), defaultBranch: 'main', mainSha: H('m'), records: noRecs, sent: { review: [], conflicts: [], fix: [], fixAttempts: 0 }, budgetLeft: { reviews: 20, conflict_fixes: 5, auto_fixes: 4 }, ticks: {}, now: NOW, ...over });
const pass = (head = H('a')) => ({ kind: 'verdict', data: { head, run: '1', verdict: 'PASS', found: 0, fixed: 0, open: 0, tier: 2, mode: 'full' } });

// ---- stacked PRs

test('declaredDeps reads "Depends on #N" lines, several forms', () => {
  assert.deepEqual(declaredDeps('Fixes a thing.\n\nDepends on #12'), [12]);
  assert.deepEqual(declaredDeps('- depends on: #3, #4 and #5'), [3, 4, 5]);
  assert.deepEqual(declaredDeps('> Requires #9'), [9]);
  assert.deepEqual(declaredDeps('This mentions #12 but depends on nothing'), []);
});

test('dependencies: based, stacked and declared; a closed one and a loop are a person\'s', () => {
  const a = pr({ number: 1, head: H('1'), headRef: 'feat/a', commits: [H('1')] });
  const based = pr({ number: 2, head: H('2'), headRef: 'feat/b', baseRef: 'feat/a', commits: [H('1'), H('2')] });
  const stacked = pr({ number: 3, head: H('3'), headRef: 'feat/c', commits: [H('1'), H('3')] });
  const declared = pr({ number: 4, head: H('4'), headRef: 'feat/d', body: 'Depends on #1', commits: [H('4')] });
  const gone = pr({ number: 5, head: H('5'), headRef: 'feat/e', body: 'Depends on #99', commits: [H('5')] });
  const free = pr({ number: 6, head: H('6'), headRef: 'feat/f', commits: [H('6')] });
  const d = dependencies([a, based, stacked, declared, gone, free], { defaultBranch: 'main', closed: { 99: { isPr: true, merged: false } }, mergedHeads: {} });
  assert.deepEqual(d[1].waitingOn, []);
  assert.deepEqual(d[2].waitingOn.map((w) => [w.number, w.how]), [[1, 'opened against its branch']]);
  assert.deepEqual(d[3].waitingOn.map((w) => w.number), [1]);
  assert.deepEqual(d[4].waitingOn.map((w) => [w.number, w.how]), [[1, 'declared']]);
  assert.match(d[5].problem, /#99, which was closed without landing/);
  assert.deepEqual(d[6], { waitingOn: [] });
  const x = pr({ number: 10, head: H('x'), headRef: 'x', body: 'Depends on #11' });
  const y = pr({ number: 11, head: H('y'), headRef: 'y', body: 'Depends on #10' });
  const loop = dependencies([x, y], { defaultBranch: 'main', closed: {}, mergedHeads: {} });
  assert.match(loop[10].problem, /loop/);
  assert.match(loop[11].problem, /loop/);
});

test('dependencies: a merged declared PR is fine; a landed base is a fact the loop found, never a guess', () => {
  const b = pr({ number: 2, baseRef: 'feat/a', body: 'Depends on #1' });
  const d = dependencies([b], { defaultBranch: 'main', closed: { 1: { isPr: true, merged: true } }, landedBase: { 2: 1 } });
  assert.deepEqual(d[2], { waitingOn: [], landedBase: 1 });
  assert.deepEqual(dependencies([b], { defaultBranch: 'main', closed: {}, landedBase: {} })[2], { waitingOn: [] }, 'no fact: ignored as before');
});

test('dependencies: gitflow — PRs into develop do not wait on a develop to main PR; forks steer nothing', () => {
  const release = pr({ number: 1, head: H('1'), headRef: 'develop', baseRef: 'main' });
  const feature = pr({ number: 2, head: H('2'), headRef: 'feat/x', baseRef: 'develop', commits: [H('2')] });
  const fork = pr({ number: 3, head: H('3'), headRef: 'f', isFork: true, body: 'Depends on #1', commits: [H('1'), H('3')] });
  const d = dependencies([release, feature, fork], { defaultBranch: 'main', closed: {}, landedBase: {} });
  assert.deepEqual(d[2].waitingOn.map((w) => w.how), ['opened against its branch'], 'still waits while open (it was ignored before; nothing is moved)');
  assert.deepEqual(d[3], { waitingOn: [] });
  const stackedOnFork = pr({ number: 4, head: H('4'), headRef: 'y', baseRef: 'f', commits: [H('3'), H('4')] });
  assert.deepEqual(dependencies([fork, stackedOnFork], { defaultBranch: 'main', closed: {}, landedBase: {} })[4].waitingOn, []);
  assert.deepEqual(declaredDeps('Depends on #1, #2, #3, #4, #5, #6, #7'), [1, 2, 3, 4, 5], 'at most five');
});

test('assess: a waiting PR gets no review, no fix, no train', () => {
  const w = assess(pr({ mergeable: 'CONFLICTING' }), ctx({ deps: { waitingOn: [{ number: 1, how: 'declared' }] } }));
  assert.equal(w.status, 'waiting');
  assert.equal(w.who, 'bot');
  assert.equal(w.action, undefined);
  assert.equal(w.ready, false);
  assert.match(w.why, /waits for #1 \(declared\)/);
  const r = assess(pr({ baseRef: 'feat/a' }), ctx({ deps: { waitingOn: [], landedBase: 1 } }));
  assert.equal(r.status, 'retarget');
  assert.equal(r.needsYou, true, 'a person moves it, never the bot');
  assert.equal(r.action, undefined);
  assert.equal(assess(pr({ baseRef: 'feat/a' }), ctx({ deps: { waitingOn: [] } })).status, 'ignored', 'another base with no PR behind it is still ignored');
  assert.equal(assess(pr(), ctx({ deps: { waitingOn: [], problem: 'x' } })).needsYou, true);
  const off = assess(pr(), ctx({ config: cfg({ stacked: false }), deps: { waitingOn: [{ number: 1, how: 'declared' }] } }));
  assert.equal(off.action.type, 'review', 'stacked: false turns it off');
});

// ---- commands

test('parseCommand: move and its alias', () => {
  assert.deepEqual(parseCommand('/mergebot retarget'), { verb: 'move', arg: null });
});

test('parseCommand: first line only; aliases; unknown words are said, not ignored', () => {
  assert.deepEqual(parseCommand('/mergebot approve'), { verb: 'approve', arg: null });
  assert.deepEqual(parseCommand('/mergebot approve ABCDEF1'), { verb: 'approve', arg: 'abcdef1' });
  assert.deepEqual(parseCommand('/mergebot fix-it\nplease'), { verb: 'fix', arg: null });
  assert.deepEqual(parseCommand('/mergebot'), { verb: 'help', arg: null });
  assert.deepEqual(parseCommand('/mergebot merge'), { verb: 'unknown', arg: 'merge' });
  assert.equal(parseCommand('please\n/mergebot approve'), null, 'not on the first line');
  assert.equal(parseCommand('/mergebotapprove'), null);
  assert.equal(parseCommand('/mergebot approve now please'), null);
});

test('approveHead: the head the board showed, or a named one that is current', () => {
  assert.deepEqual(approveHead(null, H('a'), H('a')), { head: H('a') });
  assert.match(approveHead(null, H('a'), H('b')).why, /moved/);
  assert.match(approveHead(null, undefined, H('b')).why, /name the commit/);
  assert.deepEqual(approveHead('bbbbbbb', undefined, H('b')), { head: H('b') });
  assert.match(approveHead('aaaaaaa', H('a'), H('b')).why, /not this PR's current head/);
  assert.match(approveHead(null, H('a'), H('a'), '2026-12-04T12:05:00Z', '2026-12-04T12:00:00Z').why, /only after your comment/, 'shown after the comment was written');
  assert.deepEqual(approveHead(null, H('a'), H('a'), '2026-12-04T11:55:00Z', '2026-12-04T12:00:00Z'), { head: H('a') });
});

// ---- auto-approve

test('autoApprovable: only a clean PASS waiting for the tick; never the never-list or a fixer\'s code', () => {
  const c = cfg();
  const recs = { ...noRecs, verdict: pass() };
  const a = assess(pr(), ctx({ records: recs }));
  assert.equal(a.status, 'approve');
  assert.equal(autoApprovable(pr(), a, recs, c).ok, true);
  assert.equal(autoApprovable(pr(), { ...a, status: 'red' }, recs, c).ok, false);
  const lock = pr({ files: ['src/a.js', 'package-lock.json'] });
  assert.match(autoApprovable(lock, assess(lock, ctx({ records: recs })), recs, c).why, /lockfile/);
  const own = cfg({ never: [{ reason: 'money', paths: ['src/billing/**'] }] });
  const bill = pr({ files: ['src/billing/x.js'] });
  assert.equal(autoApprovable(bill, assess(bill, ctx({ config: own, records: recs })), recs, own).ok, false);
  const fixed = { ...recs, fixes: [{ kind: 'fix', data: { head: H('0'), result: 'pushed', new_head: H('9') } }] };
  assert.match(autoApprovable(pr(), assess(pr(), ctx({ records: fixed })), fixed, c).why, /fixed automatically/);
});

test('autoApproveOn: until a time, or until switched off', () => {
  assert.equal(autoApproveOn(null, NOW), false);
  assert.equal(autoApproveOn({ until: null }, NOW), true);
  assert.equal(autoApproveOn({ until: '2026-12-04T13:00:00Z' }, NOW), true);
  assert.equal(autoApproveOn({ until: '2026-12-04T11:00:00Z' }, NOW), false);
});

test('an auto-approval reads as one on the board', () => {
  const recs = { ...noRecs, verdict: pass(), approval: { kind: 'approval', data: { head: H('a'), by: 'kim', auto: true } } };
  assert.match(assess(pr(), ctx({ records: recs })).why, /auto-approved \(switch on by @kim\)/);
});

// ---- lost runners

test('lostRunner: only GitHub saying the runner went away, or no runner at all; jobIdOf', () => {
  const cancelled = { status: 'completed', conclusion: 'failure', runner_name: 'r', steps: [{ conclusion: 'success' }, { conclusion: 'cancelled' }] };
  assert.equal(lostRunner(cancelled, [{ message: 'The runner has received a shutdown signal.' }]), true);
  assert.equal(lostRunner(cancelled, [{ message: 'The self-hosted runner lost communication with the server.' }]), true);
  assert.equal(lostRunner(cancelled, []), false, 'a timeout, a fail-fast sibling or a person cancelling is not a lost runner');
  assert.equal(lostRunner(cancelled, [{ message: 'The job running on runner r has exceeded the maximum execution time of 10 minutes.' }]), false);
  assert.equal(lostRunner({ status: 'completed', conclusion: 'failure', steps: [] }), true, 'never got a runner');
  assert.equal(lostRunner({ status: 'completed', conclusion: 'failure', steps: [{ conclusion: 'failure' }] }, [{ message: 'shutdown signal' }]), false, 'a real failure');
  assert.equal(lostRunner({ status: 'completed', conclusion: 'success', steps: [] }), false);
  assert.equal(lostRunner({ status: 'in_progress', conclusion: null }), false);
  assert.equal(jobIdOf('https://github.com/o/r/actions/runs/123/job/456'), '456');
  assert.equal(jobIdOf('https://ci.example.com/build/1'), null);
});

// ---- the board

const view = (over = {}) => ({ at: '2026-12-04T12:00:00Z', runUrl: 'u', paused: false, prs: [], train: null, departures: [], budgets: { spent: { reviews: 0, conflict_fixes: 0, auto_fixes: 0 }, limits: { reviews: 1, conflict_fixes: 1, auto_fixes: 1 } }, problems: [], ...over });

test('board: auto-approve switches, and the list of what it approved', () => {
  const off = render(view({ auto: { offered: true, on: false, approved: [] } }));
  assert.deepEqual(Object.keys(parseTicks(off.body)).filter((k) => k.startsWith('ctl:auto')), ['ctl:auto-8h', 'ctl:auto-forever']);
  const on = render(view({ auto: { offered: true, on: true, until: null, by: 'kim', approved: [{ number: 3, title: 'x', url: 'u3', head: H('3'), at: '2026-12-04T11:00:00Z' }] } }));
  assert.equal(parseTicks(on.body)['ctl:auto-on'], true);
  assert.match(on.body, /until switched off, switched on by @kim/);
  assert.match(on.body, /Approved while you were away \(1\)/);
  assert.equal(parseTicks(on.body)['ctl:auto-seen'], false);
  assert.equal(render(view({ auto: { offered: false } })).body.includes('ctl:auto'), false, 'auto_approve: false hides it');
});

test('board: one row per PR with its steps', () => {
  const p = { ...pr(), url: 'u7', title: 'a | b', a: { status: 'approve', who: 'you', why: 'passed review', needsYou: true, tier: 2 } };
  p.steps = stepsFor(p, { state: 'green' }, { ...noRecs, verdict: pass() }, { onTrain: false, approvalNeeded: true });
  assert.deepEqual(p.steps, { checks: '✅', review: '✅', ok: '👉', train: '·' });
  const body = render(view({ prs: [p] })).body;
  assert.match(body, /Every open PR, step by step \(1\)/);
  assert.match(body, /\| \[#7\]\(u7\) a \\\\\| b \|/);
  const w = { ...pr(), a: { status: 'waiting', who: 'bot', why: 'waits', tier: 2 } };
  assert.equal(stepsFor(w, { state: 'red' }, noRecs, { onTrain: false, approvalNeeded: true }).checks, '·');
});

// ---- config

test('config: approvers and notify are logins; the new switches default on', () => {
  const { config, problems } = loadConfig({ required_checks: ['t'], approvers: ['@kim', 'bad login'], notify: 'lee' });
  assert.deepEqual(config.approvers, ['kim']);
  assert.deepEqual(config.notify, ['lee']);
  assert.ok(problems.some((p) => /bad login/.test(p)));
  assert.equal(config.auto_approve, true);
  assert.equal(config.stacked, true);
  assert.equal(config.rerun_lost_runners, true);
  assert.equal(loadConfig({ auto_approve: false }).config.auto_approve, false);
});

test('watch: only CI runs the bot dispatched and that are still going, oldest first', () => {
  const bot = 'github-actions[bot]';
  const runs = [
    { id: 3, event: 'workflow_dispatch', status: 'in_progress', triggering_actor: { login: bot }, created_at: '2026-12-05T20:35:00Z' },
    { id: 1, event: 'workflow_dispatch', status: 'queued', triggering_actor: { login: bot }, created_at: '2026-12-05T20:30:00Z' },
    { id: 2, event: 'workflow_dispatch', status: 'completed', triggering_actor: { login: bot }, created_at: '2026-12-05T20:31:00Z' },
    { id: 4, event: 'workflow_dispatch', status: 'in_progress', triggering_actor: { login: 'someone' }, created_at: '2026-12-05T20:32:00Z' },
    { id: 5, event: 'pull_request', status: 'in_progress', triggering_actor: { login: bot }, created_at: '2026-12-05T20:33:00Z' },
  ];
  assert.deepEqual(botStartedRuns(runs, bot), [1, 3]);
  assert.deepEqual(botStartedRuns(undefined, bot), []);
});

test('commit checks: a dispatched CI run fills the gap the PR summary leaves', () => {
  const summary = [{ name: 'lint', state: 'SUCCESS', url: '' }];
  assert.deepEqual(missingRequired(summary, ['test', 'lint']), ['test']);
  assert.deepEqual(missingRequired(summary, ['lint']), []);
  const runs = [
    { name: 'test', status: 'completed', conclusion: 'success', html_url: 'u' },
    { name: 'lint', status: 'completed', conclusion: 'failure', html_url: 'u' },
    { name: 'build', status: 'in_progress', conclusion: null, html_url: 'u' },
  ];
  const merged = withCommitRuns(summary, runs);
  assert.deepEqual(merged.map((c) => `${c.name}:${c.state}`), ['lint:SUCCESS', 'test:SUCCESS', 'build:IN_PROGRESS']);
  assert.equal(checkState(merged, ['test', 'lint']).state, 'green');
  assert.equal(checkState(withCommitRuns([], [{ name: 'test', status: 'completed', conclusion: 'failure' }]), ['test']).state, 'red');
});

test('recheck: look again after a landing or while GitHub has not decided, at most three times', () => {
  assert.equal(recheckSoon({ landed: [5], prs: [], streak: 0 }), true);
  assert.equal(recheckSoon({ landed: [], prs: [{ mergeable: 'UNKNOWN' }], streak: 2 }), true);
  assert.equal(recheckSoon({ landed: [], prs: [{ mergeable: 'UNKNOWN', draft: true }, { mergeable: 'MERGEABLE' }] }), false);
  assert.equal(recheckSoon({ landed: [5], prs: [], streak: 3 }), false);
});
