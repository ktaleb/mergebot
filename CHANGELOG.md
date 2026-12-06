# Changelog

`v1` moves to each release below. Nothing here needs a change to your
`mergebot.yml`. Where your `.github/workflows/mergebot.yml` can gain something,
it says so.

## 1.1.2 (2026-12-06)

**Update `.github/workflows/mergebot.yml`:** in the loop job's `permissions`,
change `statuses: read` to `statuses: write`. Merge that change by hand.

- A green train now moves main under branch protection. GitHub's branch
  protection does not count check runs from CI the bot started itself, so main
  refused the move ("2 of 2 required status checks are expected"). The bot now
  restates each required check that passed in the train's own run as a commit
  status of the same name, then moves main. Without `statuses: write` the board
  says so.
- A PR that conflicts once a train lands goes to the conflict fixer within a
  minute or two. GitHub takes a moment to notice the conflict, and nothing
  woke the bot after that, so it waited for the hourly schedule. The bot now
  looks again a minute after a landing, or while GitHub has not decided.

## 1.1.1 (2026-12-05)

Found by the first live runs on a test repo:

- A train whose CI finishes within seconds no longer waits for the hourly
  schedule. The bot looked for the run it had just started before GitHub
  listed it, so the watch job never started; it now finds the train's run
  by its commit and waits for it to appear.
- A PR a fixer repaired no longer reads "waiting for test, lint" for ever.
  CI the bot starts by dispatch is missing from GitHub's PR check summary, so
  the bot now reads the commit's own check runs when a required check is
  missing.
- A train now merges as soon as its CI passes. GitHub sends no "CI finished"
  event for CI the bot started itself, so the train waited for the hourly
  schedule. A small watch job now waits on that CI and wakes the bot.
- Reviews, conflict fixes and auto-fixes start again: the Claude action refused
  runs the bot itself had started.
- The bot no longer stops on a GitHub query limit when reading open PRs.
- A review that could not start says to read its run log, not only to check
  the secret.

## 1.1 (2026-12-05)

- **Auto-approve.** A switch on the board, for 8 hours or until switched off.
  It approves what your own tick could approve, and never a never-list change or
  a fixer's commit. See [the board](docs/board.md#auto-approve).
- **Comment commands.** `/mergebot approve`, `review`, `fix`, `move`, `hold`, `urgent`,
  `pause`, `train`, `help`, typed on a PR. See [commands](docs/commands.md).
  **Your workflow file:** add the `issue_comment` trigger and the loop's
  `issue_comment` condition from [the template](templates/mergebot.yml). Without
  them, commands are still read, but only on the next pass (hourly by default).
- **Stacked PRs.** A PR built on another one waits for it. When that one lands,
  a PR opened against its branch is offered a **move** tick (never moved by
  itself). See [stacked PRs](docs/stacked-prs.md).
- **Notifications.** `notify: [login]` @-mentions you on the board when
  something new needs you.
- **Approvers.** `approvers: [login]` limits who may approve.
- **Lost runners.** A required check whose runner went away (GitHub's own
  "lost communication" or "shutdown signal" note, or no runner at all) is re-run
  once. A check you cancelled is not.
- **Every open PR, step by step.** A per-PR table on the board, and the board
  in each loop run's summary.
- **`install.sh`.** Installs the bot on your repo from your own terminal: one
  PR, and your token stored by `gh`'s own prompt.
- Fix: a PR turned back into a draft while on a train no longer lands with it.

## 1.0 (2026-12-04)

First release: reviews, delta reviews, review in pieces, the conflict fixer,
the auto-fixer, merge trains, the board, setup and health check.
