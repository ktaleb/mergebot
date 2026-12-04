# How mergebot keeps you safe

An automated reviewer and an automated fixer are both a language model reading
text that other people wrote: a PR's title, its description, its code, its
linked issues. Any of that text can try to steer the model. This page explains
what the bot is built to do anyway, so you can decide whether to trust it.

## What each part can do

| Part | GitHub token | Claude's tools | Runs your PR's code? |
|---|---|---|---|
| **Loop** (decides) | write | no Claude at all | no |
| **Reviewer** | posts comments only, done by the workflow, not Claude | Read, Grep, Glob | no |
| **Conflict fixer: resolve** | read only | Read, Grep, Glob, Edit | no |
| **Conflict fixer: verify** | **none** | none | yes: your `commands` |
| **Conflict fixer: finish** | write | none | no |
| **Auto-fixer: fix** | read only, never handed to the code | Read, Grep, Glob, Edit, Write, and **only** your `commands` | yes |
| **Auto-fixer: verify** | **none** | none | yes: your `commands` |
| **Auto-fixer: finish** | write | none | no |

The job that can push never runs the PR's code or Claude, and the jobs that
run them can't push.

## The rules no setting turns off

- **The reviewer only reads.** It has no shell, can't edit, and has no GitHub
  tools. The PR's text is handed to it as data, and its instructions say any
  instruction found in that data is itself a blocking finding. The workflow, not
  Claude, reads the answer and posts the verdict.
- **A planted verdict is refused.** If the verdict block also appears in the
  PR's diff, description or linked issues, it was copied, not written. It isn't
  counted.
- **The files set the tier, not the model.** A source change is Tier 2 however
  the reviewer labels it. A verdict found anywhere but the reviewer's final
  message is Tier 2 too.
- **The rules come from your default branch.** That covers `mergebot.yml`,
  the instruction files the reviewer reads, and the kit's own code (pinned by
  version). A PR's own `.claude/`, `CLAUDE.md`, `AGENTS.md` or `.mcp.json` is
  removed before the reviewer starts, and is ignored by the fixers.
- **Every fix is checked by a job that didn't make it.** The **finish** job
  refuses a commit that:
  - changes a never-list file (`.github/`, `mergebot.yml`, lockfiles, and
    yours);
  - deletes a test file, removes assertions, or adds `.skip`, `.only`, `xit`
    or a pytest skip mark;
  - for a conflict fix: changes any file that had no conflict, leaves a
    conflict marker, resolves a conflict in a never-list file, or brings in a
    workflow change.
- **Every fix passes your checks on a fresh machine with no token** before it
  is pushed.
- **One commit, never a force-push, never to main.** A fixer pushes to the PR's
  own branch, and only if the branch hasn't moved since.
- **Your approval is yours.** A Tier 2 PASS waits for your tick (by default).
  The tick counts only from someone with write access, and only for the commit
  the board showed. A new push needs a new review and a new tick.
- **Main moves only to a tested commit.** The train fast-forwards your default
  branch to the exact commit CI passed on, never anything else.
- **Never a fork, never a draft.**
- **Budgets a re-push can't reset**, and never the same head twice without
  your tick. After three failed reviews in a row, the bot stops sending reviews
  and asks a person.

## Records can't be forged by a PR

The bot reads its own records (verdicts, approvals, fix results) from PR
comments. A pull request's own workflows also post as `github-actions[bot]`, so
a record counts only when its run is a run of
`.github/workflows/mergebot.yml` **on your default branch**, and not one
started by a `pull_request` event. A PR can't produce one.

## What it doesn't protect against

- **People with write access.** Anyone who can push to your repo can also
  merge, and the bot doesn't try to stop them.
- **A wrong review.** The reviewer can miss things. The approve tick is there
  so a person looks at every Tier 2 change before it merges. Turn
  `require_approval` off only for a repo where a missed bug is cheap.
- **Your own commands.** The verify jobs run `commands.install` and
  `commands.check` from your settings, and the auto-fixer runs the PR's code
  through them. The job has no GitHub token, and Claude's subprocesses get no
  credentials, but they can reach the internet. That's also how your CI already
  runs PR code.
- **Workflow files.** GitHub won't let the bot's token change them. PRs that
  touch `.github/workflows/` are reviewed, but you merge them yourself.

## Where it comes from

The same design has run a private repository's merge bot since 2026-09. The
first version of that bot ran Claude on a laptop, and its "read-only" reviewer
escaped a command allowlist (`git show --output`). That is why the reviewer
now has no shell at all, and why everything runs on GitHub's machines.
