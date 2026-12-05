# Stacked PRs

A PR that needs another PR first **waits** for it. While it waits, the bot
doesn't review it, fix it or put it on a train, because any of that would be
spent on code that can't land yet, and its diff still carries the other PR's
changes.

## How the bot tells

PR **B** depends on open PR **A** when any of these holds:

| How | What it means |
|---|---|
| **opened against its branch** | B's base branch is A's branch. |
| **built on its commits** | B contains A's latest commit (B was branched from A). |
| **declared** | B's description has a line `Depends on #A` (also `Requires #A`, `Depends on: #A, #C`; at most 5 numbers). Use this for what git can't see. Ignored on drafts and on PRs from forks. |

The board shows B under **The bot is on it** as *waits for #A (how)*.

## When A lands

B goes on like any PR: its diff is now its own, so it's reviewed, approved and
merged as usual.

A B that was **opened against A's branch** still points at that branch. The bot
lists it under Needs you with a tick, **move it to the default branch**, or
type `/mergebot move` on B. The bot never moves it by itself: in a gitflow repo
a PR against `develop` or `release/*` must stay there. Only branches whose PR
targets the default branch count as "A's branch", so `develop` itself never
makes a PR wait.

## When it needs you

- A was **closed without landing**: B is listed under Needs you. Remove the
  `Depends on` line, rebase B, or close it.
- B targets a branch that **no PR owns and never landed**: point it at the
  default branch.
- **A loop**: two PRs wait on each other, and neither can land first. Break it.

## The recommended way

Build B on A's branch, but open B against the **default branch**, and say so:

```bash
git switch -c feature-b origin/feature-a
gh pr create --base main --body "… Depends on #A"
```

Keep it one level deep. A chain of PRs, each opened against the one before,
works, but every link waits for the one before it.

To turn all of this off, set `stacked: false` in `mergebot.yml`.
