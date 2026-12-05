// STACKED PRs: a PR that needs another PR first. Pure — the loop gathers the
// facts, this decides.
//
// A PR B depends on an open PR A when:
//   - based:    B's base branch is A's head branch and A targets the default
//               branch (B was opened against A);
//   - stacked:  B contains A's head commit (B was branched from A);
//   - declared: B's description has a line "Depends on #A" (for what git cannot see).
// While A is open, B WAITS: no review, no fix, no train — each would be spent
// on code that cannot land yet, and B's diff still carries A's changes. When A
// lands, B goes on like any PR. A B opened against A's branch is NOT moved by
// itself: the bot asks a person ("move it to main"), because a branch that
// once had a PR merged from it may be a long-lived one (gitflow's `develop`).
// A closed without landing, or a loop, is a person's.

export const DECLARED = /^[ \t>*-]*(?:depends on|depends-on|requires|after)[ \t]*:?[ \t]*((?:#\d+(?:[ \t]*(?:,|and|&)?[ \t]*))+)/gim;
export const MAX_DECLARED = 5;

/** PR numbers a description declares it depends on (at most MAX_DECLARED). Pure. */
export function declaredDeps(body) {
  const out = new Set();
  for (const m of String(body ?? '').matchAll(DECLARED)) for (const n of m[1].matchAll(/#(\d+)/g)) out.add(Number(n[1]));
  return [...out].slice(0, MAX_DECLARED);
}

/**
 * @param {object[]} prs open PRs: { number, head, headRef, baseRef, body, commits: string[], isFork, draft }
 * @param {object} ctx {
 *   defaultBranch,
 *   closed: { [number]: { merged: boolean, isPr: boolean } }  — declared numbers that are not open,
 *   landedBase: { [number]: number }                          — B → the PR A it was opened against,
 *                                                                which has since landed }
 * @returns {{ [number]: { waitingOn: {number, how}[], problem?: string, landedBase?: number } }}
 */
export function dependencies(prs, ctx) {
  const open = new Map(prs.map((p) => [p.number, p]));
  const byBranch = new Map(prs.filter((p) => !p.isFork && p.baseRef === ctx.defaultBranch).map((p) => [p.headRef, p]));
  const out = {};
  for (const b of prs) {
    const d = { waitingOn: [] };
    out[b.number] = d;
    if (b.isFork) continue; // a fork's description and branches steer nothing
    const add = (number, how) => { if (number !== b.number && !d.waitingOn.some((w) => w.number === number)) d.waitingOn.push({ number, how }); };
    if (b.baseRef !== ctx.defaultBranch) {
      const a = byBranch.get(b.baseRef);
      if (a) add(a.number, 'opened against its branch');
      else if (ctx.landedBase?.[b.number]) d.landedBase = ctx.landedBase[b.number];
    }
    const commits = new Set(b.commits ?? []);
    for (const a of prs) if (a.number !== b.number && !a.isFork && a.head !== b.head && commits.has(a.head)) add(a.number, 'built on its commits');
    if (b.draft) continue;
    for (const n of declaredDeps(b.body)) {
      if (open.has(n)) add(n, 'declared');
      else if (ctx.closed?.[n]?.isPr && !ctx.closed[n].merged) d.problem ??= `depends on #${n}, which was closed without landing: remove the "Depends on #${n}" line, or close this one`;
    }
  }
  // A loop is a person's: neither can land first.
  for (const [n, d] of Object.entries(out)) {
    const seen = new Set([Number(n)]);
    const stack = d.waitingOn.map((w) => w.number);
    while (stack.length) {
      const m = stack.pop();
      if (m === Number(n)) { d.problem = 'is part of a dependency loop (each waits on the other): break it'; break; }
      if (seen.has(m)) continue;
      seen.add(m);
      for (const w of out[m]?.waitingOn ?? []) stack.push(w.number);
    }
  }
  return out;
}

/** The words for a waiting PR. Pure. */
export const waitWords = (d) => `waits for ${d.waitingOn.map((w) => `#${w.number} (${w.how})`).join(', ')} to land`;
