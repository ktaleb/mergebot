# Install mergebot

About ten minutes. You need admin rights on the repo and a CI workflow that
runs your checks on pull requests. If you have no CI yet, step 0 gives you one.

> **The quick way.** [`install.sh`](../install.sh) does steps 1–3 from your own
> terminal (git and a logged-in [GitHub CLI](https://cli.github.com)):
>
> ```bash
> curl -fsSLo install.sh https://raw.githubusercontent.com/ktaleb/mergebot/v1/install.sh
> bash install.sh
> ```
>
> It finds your CI, adds `workflow_dispatch` to it if needed, opens a PR named
> "Install mergebot", and offers to store your Claude token. You paste the
> token into `gh`'s own prompt; the script never sees it. Then merge the PR and
> continue at step 4. The steps below are what it does, for doing it by hand.

## 0. Have a CI workflow

The bot merges only what your CI has proven, so it needs at least one check.
If your repo has none, add `.github/workflows/ci.yml`:

```yaml
name: CI
on:
  pull_request:
  workflow_dispatch:      # the bot needs this (step 2)
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm ci
      - run: npm test
```

Each **job** is a check, and its check name is the job's `name:` (or its key,
`test` here). Those names go in `required_checks` later.

## 1. Copy the bot's workflow

Copy [`templates/mergebot.yml`](../templates/mergebot.yml) to
**`.github/workflows/mergebot.yml`**. The path matters: the bot trusts its own
records only when they come from that file on your default branch.

Change exactly one line, the one marked `EDIT`:

```yaml
  workflow_run:
    workflows: [CI]   # EDIT: replace CI with the `name:` of your CI workflow
```

Use the `name:` at the top of your CI file, not its filename.

## 2. Let the bot start your CI

Add `workflow_dispatch:` under your CI workflow's `on:` (it is already in the
example in step 0):

```yaml
on:
  pull_request:
  workflow_dispatch:
```

**Why:** the bot tests a train, and its own fix commits, by starting your CI on
that branch. A push made with a job's own token starts no workflow, which is how
GitHub avoids loops. `workflow_dispatch` is the one event it may start.

## 3. Add your Claude token

The bot uses your Claude account. Nobody else's account is ever used.

**With a Claude plan (Pro / Max):** on your computer, with
[Claude Code](https://docs.claude.com/en/docs/claude-code) installed:

```
claude setup-token
```

It prints a long-lived token. Then in your repo:
**Settings → Secrets and variables → Actions → New repository secret**

- Name: `CLAUDE_CODE_OAUTH_TOKEN`
- Secret: the token

**With an API key instead:** create a key at console.anthropic.com and add it as
the secret `ANTHROPIC_API_KEY`.

Set one of the two. Don't paste the token anywhere else.

## 4. Let Actions open the setup PR

**Settings → Actions → General → Workflow permissions:**

- choose **Read and write permissions**;
- tick **Allow GitHub Actions to create and approve pull requests**.

The bot never approves pull requests; the approval is your tick on the board.
GitHub ties "create" and "approve" to one box, and setup needs it only to open
its PR. If you would rather leave it off, setup writes the settings file into
its run summary, and you add it by hand.

## 5. Branch protection (recommended)

The bot moves your default branch to a commit whose checks passed. Protect the
branch so nothing else can:

**Settings → Branches → Add rule** (or **Rules → Rulesets**) for your default branch:

- ✅ **Require status checks to pass**: pick your CI checks;
- ❌ do **not** tick "Require a pull request before merging" or "Require
  approvals". The bot doesn't merge through GitHub's PR button. It moves the branch
  to the exact commit CI tested, and GitHub marks the PRs merged. Your approval
  is the tick on the board.

## 6. Run setup

**Actions → mergebot → Run workflow → task: `setup` → Run workflow.**

Setup does these things, and is safe to run again any time:

- creates the labels `urgent`, `hold`, `needs-decision` and `merge-board`;
- creates the **board**, a pinned issue named "🚆 mergebot board";
- creates the `mergebot-state` branch, which is the bot's memory (never edit it);
- if you have no `mergebot.yml`, **opens a PR proposing one**, filled in from
  your CI's job names and your `package.json` / `pyproject.toml` / `go.mod`;
- runs a **health check**. Problems show at the top of the board under
  **Needs you**, and in the run's summary page, each with what to do.

## 7. Merge the settings PR

Open the PR "Set up mergebot", read `mergebot.yml` and fix what's wrong.
Usually that means `required_checks` (your CI's job names) and
`commands.check` (how to test your code). Then **press Merge yourself**. The bot
never merges a change to its own settings.

Every setting is explained in [config.md](config.md).

## 8. Try it

Open a small pull request. Within a few minutes of its CI going green, the
board shows it **being reviewed**. When the verdict is PASS, tick
**approve** on the board. On the next pass it boards a train, the train's CI
runs, and your main branch moves. The PR shows as merged.

If anything on the board says ⚠️, the line says what to do. More help is in
[troubleshooting.md](troubleshooting.md).

## Removing it

Delete `.github/workflows/mergebot.yml` and `mergebot.yml`, the
`mergebot-state` branch, and the board issue. Nothing else is left behind.
