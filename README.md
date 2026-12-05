<div align="center">

# mergebot

**Claude reviews your pull requests. You approve with one tick. The bot merges them safely.**

Runs entirely on GitHub Actions — nothing to host, no server, no machine of your own.

[![Tests](https://github.com/ktaleb/mergebot/actions/workflows/test.yml/badge.svg)](https://github.com/ktaleb/mergebot/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-v1-8250df.svg)](CHANGELOG.md)

[Get started](#get-started) · [The board](#steer-it-from-one-pinned-issue) · [Commands](docs/commands.md) · [Safety](docs/safety.md) · [Docs](#documentation)

</div>

<br>

<p align="center">
  <img src="docs/images/flow.svg" width="900" alt="How a pull request gets merged: 1. you open a PR, 2. your CI passes, 3. Claude reviews it, read-only, 4. you approve with one tick, 5. the bot tests it on top of main and merges it.">
</p>

## What it does

| | |
|---|---|
| 🔍 **Reviews every PR** | Once your checks are green, Claude reads the change and posts **PASS** or **FAIL** with its findings. The reviewer can only read: it can't run, edit or post anything itself. |
| ✅ **Waits for your OK** | A reviewed PR merges only after you tick **approve** — on your desktop, in the GitHub phone app, or with a `/mergebot approve` comment. |
| 🚆 **Merges in trains** | Ready PRs are merged onto main together and tested together. Main moves only to the exact commit that passed. |
| 🔧 **Fixes conflicts and red PRs** | Claude resolves merge conflicts, and fixes a failing check when you ask. Every fix is re-tested on a fresh machine, and a fix that weakens a test is refused. |

Plus: auto-approve while you're away, [stacked PRs](docs/stacked-prs.md),
@-mention notifications, and an automatic re-run when GitHub loses a CI machine.

## Get started

About ten minutes. Here's what you need before you begin:

- [ ] **Admin rights** on the GitHub repository.
- [ ] **A CI workflow** that runs your tests on pull requests. No CI yet? [Copy this one](docs/install.md#0-have-a-ci-workflow).
- [ ] **A Claude subscription or an Anthropic API key.** The bot runs on your own account, never anyone else's.
- [ ] **The [GitHub CLI](https://cli.github.com)**, logged in (`gh auth login`). Only for the quick install below.

### Step 1 — Install the bot

In a terminal, inside a clone of your repository:

```bash
curl -fsSLo install.sh https://raw.githubusercontent.com/ktaleb/mergebot/v1/install.sh
bash install.sh
```

The script finds your CI and opens a pull request named **Install mergebot**.
It changes nothing on your main branch.

> Prefer to do it by hand? It's one file to copy and one line to edit — see
> [docs/install.md](docs/install.md).

### Step 2 — Give it your Claude token

The script asks for this at the end. If you skipped it, or installed by hand:

1. In a terminal, run `claude setup-token` and copy the token it prints.
   (Using an Anthropic API key instead? Have that ready.)
2. On GitHub, open your repository → **Settings** → **Secrets and variables** →
   **Actions** → **New repository secret**.
3. **Name:** `CLAUDE_CODE_OAUTH_TOKEN` (or `ANTHROPIC_API_KEY` for an API key).
   **Secret:** paste it. Click **Add secret**.

The token stays in your repository's secrets. The bot never shows it, and nobody
else's token is ever used.

### Step 3 — Merge and run setup

1. Merge the **Install mergebot** pull request.
2. Start the setup task. In your repository: **Actions** → **mergebot** →
   **Run workflow** → choose **setup** → **Run workflow**. Or from a terminal:

   ```bash
   gh workflow run mergebot.yml -f task=setup
   ```
3. Setup opens a second pull request, **Set up mergebot**, with your settings
   filled in from your repository: which checks must pass, how to run your
   tests, and daily limits. Read it, then merge it.

### Step 4 — Try it

Open any pull request. Within a few minutes of its checks passing, Claude's
review appears on the PR, and the PR shows up on the board under
**Needs you**. Tick **approve**, and it merges in the next train.

## Steer it from one pinned issue

The bot keeps one issue pinned to your repository, **the board**. It shows
what needs you, what the bot is doing, and where every open PR stands. Tick a
box and the bot acts within a minute or two.

<p align="center">
  <img src="docs/images/board.svg" width="900" alt="The board: switches to pause the bot or auto-approve; a Needs you list with an approve tick for each reviewed PR; the train in flight; and a table of every open PR, step by step.">
</p>

It works in the **GitHub phone app** too: open the repository, then **Issues**,
then the pinned board, and tap a box. Only people with write access can steer
it. More in [the board guide](docs/board.md).

### Or type a command on the PR

| Comment | What it does |
|---|---|
| `/mergebot approve` | Approve the commit the board showed |
| `/mergebot review` | Review again |
| `/mergebot fix` | Fix a red PR or a conflict |
| `/mergebot hold` · `/mergebot unhold` | Keep it out of trains, or let it back in |
| `/mergebot pause` · `/mergebot resume` | Stop or restart the whole bot |
| `/mergebot help` | List every command |

## Safe by design

- **The reviewer only reads.** No shell, no edits, no posting. Its verdict is
  checked and posted by the workflow, not by Claude.
- **A person approves** every reviewed change before it merges, unless you
  switch on auto-approve, which still never covers the paths you list as
  sensitive or code a fixer wrote.
- **Every fix is re-checked** on a fresh machine with no access to your secrets,
  and a fix that skips or weakens a test is refused.
- **Main only moves to a commit that passed**: the train tests exactly what
  will land.

The full account, including what the bot can never do, is in
[How it keeps you safe](docs/safety.md).

## What it costs

- **Claude:** your own plan or API key. A review is one Claude session, and
  daily limits in your settings cap how many run ([details](docs/config.md#budgets)).
- **GitHub Actions:** free on public repositories. On a private one, each bot
  pass is about a minute of your 2,000 free monthly minutes, and a review
  5–10 minutes ([details](docs/costs.md)).

## Documentation

| | |
|---|---|
| [Install](docs/install.md) | Every step by hand, including branch protection |
| [The board](docs/board.md) | Every section and every tick, on desktop and phone |
| [Commands](docs/commands.md) | `/mergebot …` comments on a PR |
| [Stacked PRs](docs/stacked-prs.md) | PRs that need another PR first |
| [Settings](docs/config.md) | Every key in `mergebot.yml`, with its default |
| [How it keeps you safe](docs/safety.md) | What the bot can and cannot do, and why |
| [Troubleshooting](docs/troubleshooting.md) | Each warning and refusal, with the fix |
| [Costs](docs/costs.md) | Claude usage and Actions minutes |
| [Upgrading](docs/upgrading.md) · [Changelog](CHANGELOG.md) | Versions, and pinning to a commit |
| [Examples](examples/) | A small Node repo and a small Python repo, installed |

---

<sub>This is the merge bot behind a private production repository, packaged so
any repo can use it. MIT licensed.</sub>
