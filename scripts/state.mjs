// The bot's memory: an orphan branch `mergebot-state` holding state.json and
// log.txt. Written only by the loop, whose Actions concurrency group lets one
// loop run at a time, so the branch moves one commit per run. Written through
// the git data API (no checkout), never force-pushed: a ref that moved under
// us means a second writer, and the write is refused rather than lost.
//
// Deleting the branch resets the bot to "nothing in flight".

import { gh, ghIn, ghJson, REPO, todayUtc } from './lib.mjs';

export const STATE_BRANCH = 'mergebot-state';
const LOG_LINES = 2000;

export const emptyState = () => ({
  version: 1,
  day: todayUtc(),
  spent: { reviews: 0, conflict_fixes: 0, auto_fixes: 0 },
  sent: {},        // "<pr>": { review: [head…], conflicts: [head@main…], fix: [head…], fixAttempts: n }
  train: null,     // { branch, sha, base, prs: [{ number, head }], started, size }
  queue: [],       // batches still to try after a red train: [[pr numbers]]
  departures: [],  // [{ at, prs: [n], sha }] newest first, last 10
  board: { number: null, lastHash: null, lastTicks: {} },
  health: { at: null, lines: [] },
  failures: 0,     // loop runs in a row that crashed
});

/** Roll the day: budgets are per UTC day and a re-push cannot reset them. */
export function rollDay(state, today = todayUtc()) {
  if (state.day !== today) { state.day = today; state.spent = { reviews: 0, conflict_fixes: 0, auto_fixes: 0 }; }
  return state;
}

const b64 = (s) => Buffer.from(s, 'base64').toString('utf8');

/** { state, log, sha } — sha of the branch head, null when it does not exist yet. */
export function readState() {
  let ref;
  try { ref = ghJson('api', `repos/${REPO}/git/ref/heads/${STATE_BRANCH}`); } catch (e) {
    if (/404|Not Found/.test(`${e.stderr} ${e.message}`)) return { state: emptyState(), log: '', sha: null };
    throw e;
  }
  const sha = ref.object.sha;
  const read = (path) => {
    try { return b64(ghJson('api', `repos/${REPO}/contents/${path}?ref=${sha}`).content); } catch { return null; }
  };
  let state = emptyState();
  try { state = { ...emptyState(), ...JSON.parse(read('state.json') ?? '{}') }; } catch { /* a broken file is a fresh start */ }
  return { state, log: read('log.txt') ?? '', sha };
}

/** One commit with both files, on top of `parent` (null = create the branch). */
export function writeState(state, log, parent, message = 'mergebot: state') {
  const tail = log.split('\n').slice(-LOG_LINES).join('\n');
  // On stdin: one argv string is capped at 128 KB on Linux, and the log is bigger.
  const blob = (content) => JSON.parse(ghIn(JSON.stringify({ content, encoding: 'utf-8' }), 'api', `repos/${REPO}/git/blobs`, '--input', '-')).sha;
  const tree = JSON.parse(ghIn(JSON.stringify({
    tree: [
      { path: 'state.json', mode: '100644', type: 'blob', sha: blob(JSON.stringify(state, null, 2) + '\n') },
      { path: 'log.txt', mode: '100644', type: 'blob', sha: blob(tail + '\n') },
      { path: 'README.md', mode: '100644', type: 'blob', sha: blob('# mergebot state\n\nWritten by the merge bot on every run. Do not edit by hand; delete the branch to reset the bot.\n') },
    ],
  }), 'api', `repos/${REPO}/git/trees`, '--input', '-')).sha;
  const commit = JSON.parse(ghIn(JSON.stringify({ message, tree, parents: parent ? [parent] : [] }),
    'api', `repos/${REPO}/git/commits`, '--input', '-')).sha;
  if (parent) ghIn(JSON.stringify({ sha: commit, force: false }), 'api', '-X', 'PATCH', `repos/${REPO}/git/refs/heads/${STATE_BRANCH}`, '--input', '-');
  else ghIn(JSON.stringify({ ref: `refs/heads/${STATE_BRANCH}`, sha: commit }), 'api', `repos/${REPO}/git/refs`, '--input', '-');
  return commit;
}

/** The per-PR record of what was sent, created on first use. */
export function sentFor(state, pr) {
  const k = String(pr);
  state.sent[k] ??= { review: [], conflicts: [], fix: [], fixAttempts: 0 };
  return state.sent[k];
}

/** Forget PRs that are no longer open (keeps state.json small). */
export function pruneSent(state, openNumbers) {
  const open = new Set(openNumbers.map(String));
  for (const k of Object.keys(state.sent)) if (!open.has(k)) delete state.sent[k];
}

export { gh };
