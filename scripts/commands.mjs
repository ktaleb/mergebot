// COMMENT COMMANDS: the board's ticks, typed as a comment — handy on a phone,
// and on the PR you are already looking at.
//
//   /mergebot approve [sha]   approve the commit the board showed (or the one named)
//   /mergebot review          review again (a full review of the current head)
//   /mergebot fix             send it to the auto-fixer or the conflict fixer
//   /mergebot move            move a PR whose base PR landed onto the default branch
//   /mergebot hold | unhold   set or clear `hold`
//   /mergebot urgent | normal set or clear `urgent`
//   /mergebot pause | resume  the whole bot (on any PR or the board)
//   /mergebot train           run a train now
//   /mergebot help            list these
//
// Only the comment's FIRST line counts, and only from someone with write access
// (approve: an approver). The loop scans new comments on every pass, so a
// command is never lost when several arrive at once. Parsing is pure.

export const VERBS = {
  approve: 'pr', review: 'pr', fix: 'pr', move: 'pr', hold: 'pr', unhold: 'pr', urgent: 'pr', normal: 'pr',
  pause: 'any', resume: 'any', train: 'any', help: 'any',
};
const ALIASES = { 'review-again': 'review', 'fix-it': 'fix', 'not-urgent': 'normal', 'run-train': 'train', unpause: 'resume', retarget: 'move' };

/** { verb, arg } from a comment, or null when it is not a command. Pure. */
export function parseCommand(body) {
  const first = String(body ?? '').replace(/^﻿/, '').split('\n')[0].trim();
  const m = /^\/mergebot(?:\s+([a-z-]+))?(?:\s+([0-9a-f]{7,40}))?\s*$/i.exec(first);
  if (!m) return null;
  const word = (m[1] ?? 'help').toLowerCase();
  const verb = ALIASES[word] ?? word;
  if (!(verb in VERBS)) return { verb: 'unknown', arg: word };
  return { verb, arg: m[2]?.toLowerCase() ?? null };
}

export const HELP = [
  '**mergebot commands** (first line of a comment; write access needed):',
  '- `/mergebot approve [sha]` — approve the commit the board showed, or the one named',
  '- `/mergebot review` — review again',
  '- `/mergebot fix` — send it to the auto-fixer or the conflict fixer',
  '- `/mergebot move` — move a PR whose base PR landed onto the default branch',
  '- `/mergebot hold` · `/mergebot unhold`',
  '- `/mergebot urgent` · `/mergebot normal`',
  '- `/mergebot pause` · `/mergebot resume` · `/mergebot train`',
].join('\n');

/**
 * Which head an approve command approves. Pure.
 * Without a sha: the head the board last showed for that PR (what the person
 * was looking at), and only if the board showed it BEFORE the comment was
 * written. With one: that head, if it is still the PR's head.
 * @returns {{ head?: string, why?: string }}
 */
export function approveHead(arg, shownHead, currentHead, shownAt = null, commentAt = null) {
  if (arg) {
    if (currentHead && currentHead.startsWith(arg)) return { head: currentHead };
    return { why: `\`${arg}\` is not this PR's current head (\`${(currentHead ?? '').slice(0, 12)}\`)` };
  }
  if (!shownHead) return { why: 'the board has not shown this PR as waiting for approval yet; name the commit: `/mergebot approve <sha>`' };
  if (currentHead && shownHead !== currentHead) return { why: `the PR moved since the board showed \`${shownHead.slice(0, 12)}\`; it needs a new review first` };
  if (shownAt && commentAt && Date.parse(shownAt) > Date.parse(commentAt)) {
    return { why: `the board showed \`${shownHead.slice(0, 12)}\` only after your comment; approve again, or name it: \`/mergebot approve ${shownHead.slice(0, 12)}\`` };
  }
  return { head: shownHead };
}
