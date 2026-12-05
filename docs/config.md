# Settings: `mergebot.yml`

The file lives at the **repo root** and is read from the **default branch
only**, never from a pull request. A PR can't change the rules it is judged by.
A PR that changes `mergebot.yml` waits for your own approval like any never-list
change, and takes effect only once it's merged.

Every key has a default. Unknown keys are reported on the board.

```yaml
required_checks: [build, test]
ci_workflow: ci.yml
never:
  - reason: changes the database
    paths: ["db/migrations/**", "**/schema.prisma"]
frozen_ordered:
  dir: db/migrations
  pattern: '^\d{14}_'
commands:
  install: npm ci
  check: [npm run lint, npm test]
review:
  model: claude-sonnet-5-5
  instructions: [CLAUDE.md, AGENTS.md, CONTRIBUTING.md]
require_approval: true
approvers: []          # empty: anyone with write access
auto_approve: true     # offer the auto-approve switch on the board
notify: []             # logins to @-mention when something new needs you
stacked: true          # a PR that needs another PR first waits for it
rerun_lost_runners: true
budgets: { reviews: 20, conflict_fixes: 5, auto_fixes: 4 }
auto_fix: on_request
conflict_fix: automatic
```

## `required_checks` (list, default `[]`)

The check names that must be green on a PR's head before it is reviewed or
merged. A check name is a CI job's `name:`, or its key when it has none. A
matrix job reports one name per combination (`test (20)`, `test (22)`), so list
each one. With an empty list nothing proves a PR works, and the board warns you.

## `ci_workflow` (string)

The filename in `.github/workflows/` of the CI that produces those checks, for
example `ci.yml`. The bot starts it on train branches and after its own fixes,
so it **must accept `workflow_dispatch`**. With no `ci_workflow`, no train runs.

## `never` (list)

Paths that no automated decision covers alone. A PR touching one:

- always waits for your **approve** tick, even when `require_approval` is false
  or the review says Tier 1;
- after a PASS, gets a full review for any new push (never a cheaper delta);
- can't be changed by either fixer, except a file the PR itself added (so a
  fixer can repair the new migration in the PR it belongs to);
- if it conflicts, is left for a person to resolve.

```yaml
never:
  - reason: touches payments          # shown on the board
    paths: ["src/billing/**", "**/*stripe*"]
```

Globs: `**` matches any depth, `*` matches within one folder, `?` matches one
character, `{a,b}` matches either.

**Always on the list, whatever you write:** `.github/**`, `mergebot.yml`, and
every lockfile (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`,
`poetry.lock`, `uv.lock`, `Cargo.lock`, `go.sum`, `Gemfile.lock`,
`composer.lock`, `Pipfile.lock`, `bun.lockb`).

## `frozen_ordered` (optional)

For a folder of files that run in name order, such as database migrations.
When the conflict fixer merges main into a PR whose new file now sorts before
the newest one on main, it stops and tells you to rename the file. A migration
that sorts too early would run out of order, or not at all.

## `commands`

How to test the code, used by the fixers:

- `install`: one command run first (`npm ci`, `pip install -r requirements.txt`);
- `check`: a list of commands that must all pass (`npm test`, `npm run lint`).

The **verify** job runs them on a fresh machine, with no token and no secret,
before any fix is pushed. Claude itself runs nothing: it reads and edits, and
this job is what proves the fix. Keep them fast and self-contained (no secrets,
no services the runner doesn't have).

## `review`

| Key | Default | |
|---|---|---|
| `model` | `claude-sonnet-5-5` | The reviewer's model (`claude-opus-5-5` reviews harder, costs more) |
| `max_turns` | `60` | A full review's turn limit |
| `delta_max_turns` | `30` | A delta review's turn limit |
| `delta_max_lines` | `300` | After a PASS, a push this small (no merge commit, nothing on the never-list) gets a **delta** review of just the change |
| `skip_paths` | `["**/*.md"]` | A PR touching only these needs no review at all (Tier 0) |
| `low_risk_paths` | tests and docs | A PR touching only these is at most Tier 1, which merges on a PASS without your tick |
| `instructions` | `[CLAUDE.md, AGENTS.md, CONTRIBUTING.md]` | Your project's rules, which the reviewer reads from the **default branch** (missing files are skipped) |
| `pieces` | see below | Splitting large PRs |

`pieces`: a PR over `split_files` (80) files or `split_lines` (5,000) changed
lines is reviewed in pieces of at most `files` (40) files and `lines` (3,000)
lines, up to four at a time. The PR gets one verdict: PASS only if every piece
passed. A PR over `max_files` (250) or `max_lines` (15,000) is never sent; the
board asks you to review it.

## `fix`

`model` (default `claude-sonnet-5-5`) and `max_turns` (60) for both fixers.

## `require_approval` (default `true`)

When true, a PR whose review PASSED at **Tier 2** (anything beyond tests and
docs) waits for your **approve** tick. Set it to `false` to let Tier 2 PASSes
merge by themselves. The never-list still always waits for you.

## `approvers` (list of logins, default `[]`)

Who may **approve** (the tick, or `/mergebot approve`) and switch
**auto-approve** on. Empty means anyone with write access to the repo. Named
people still need write access.

```yaml
approvers: [alice, bob]
```

Everything else (pause, urgent, hold, fix it, review again) stays open to
anyone with write access.

## `auto_approve` (default `true`)

Whether the board offers the **auto-approve** switch at all. Set `false` and
every approval is a person's tick. See [the board](board.md#auto-approve).

## `notify` (list of logins, default `[]`)

People to @-mention on the board when something **new** lands under Needs you.
GitHub then notifies them by mail, on the web and as a push on the phone app.
One comment per pass, naming only what was not there on the last pass.

```yaml
notify: [alice]
```

## `stacked` (default `true`)

Whether a PR that needs another PR first waits for it. See
[stacked PRs](stacked-prs.md).

## `rerun_lost_runners` (default `true`)

A required check that failed with **no failing step** (GitHub lost the runner,
or the job was cancelled before anything failed) is re-run once per commit
instead of being called red. A second loss is red as usual.

## `budgets`

Per UTC day, counted on the bot's state branch, so pushing again doesn't
reset them:

- `reviews` (20): a delta review counts ¼, and each piece of a large PR counts
  as one;
- `conflict_fixes` (5);
- `auto_fixes` (4).

When a budget is spent, the board says so and waits for the next day. There
are also fixed limits: at most two reviews, one conflict fix and one auto-fix
run at a time.

## `auto_fix` (default `on_request`)

- `on_request`: a red PR or failed review waits under Needs you until you tick
  **fix it**;
- `automatic`: sent by itself, at most twice per PR. After that, only your tick
  sends it.

## `conflict_fix` (default `automatic`)

- `automatic`: a PR that conflicts with main goes to the conflict fixer, once
  per head per main and at most three times per head;
- `on_request`: only when you tick **fix it**;
- `off`: never. The board asks you to merge main in.

## The schedule

How often the bot wakes without an event is the `cron:` line in
`.github/workflows/mergebot.yml` (hourly by default). Most of the time it
wakes on events instead: CI finishing, its own jobs finishing, a tick on the
board. On a private repo a less frequent schedule saves minutes ([costs](costs.md)).
