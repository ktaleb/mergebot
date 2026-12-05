# mergebot

A merge bot that lives entirely on GitHub Actions. Nothing to host and no
machine of your own. You set it up yourself in about ten minutes.

It does four jobs on your repo:

- **Reviews** every pull request once its checks are green. Claude reads the code
  and posts a PASS or FAIL verdict with its findings. The reviewer can only read:
  it can't run anything, edit anything or post anything itself.
- **Fixes conflicts** with your main branch. It merges main in, Claude resolves
  only the conflicted files, the result is tested on a fresh machine, and one
  merge commit is pushed.
- **Fixes red PRs** when you ask: a failed review or a failing check. Claude
  fixes it without write access, a fresh machine re-runs your checks, and one
  commit is pushed. A fix that skips or weakens a test is refused.
- **Merges in trains.** Ready PRs are merged onto main together, tested together,
  and main moves only to the exact commit that passed.

You steer it from **one pinned issue, the board**. It lists what needs you
(approve, review again, fix it) and what the bot is doing. It also works in the
GitHub phone app, where you can tick the boxes.

And around those four:

- **Comment commands**: `/mergebot approve`, `/mergebot fix`, `/mergebot hold`
  and the rest, typed on the PR you're reading.
- **Auto-approve while you're away**: for 8 hours or until switched off. It
  never approves a never-list change or code a fixer wrote.
- **Stacked PRs**: a PR built on another waits for it, then goes on by itself.
- **Notifications**: an @-mention when something new needs you, so GitHub
  pushes it to your phone.
- **A table of every open PR**, step by step: checks, review, your OK, train.
- **Self-healing CI**: a check that failed because GitHub lost the runner is
  re-run once.

```
PR opened → your CI runs → green → Claude reviews → PASS → you tick "approve"
          → it boards the next train → train CI green → main moves → PR merged
```

## What it costs

- **Claude:** your own Claude plan (`claude setup-token`) or an Anthropic API key.
  It goes in a repository secret, and nobody else's token is ever used. A review
  is one Claude session. Daily budgets cap how many run (see
  [config](docs/config.md#budgets)).
- **GitHub Actions:** public repos pay nothing. On a private repo, every run
  counts against your free 2,000 minutes a month: a loop run is about a minute,
  and a review takes 5–10 minutes. See [costs](docs/costs.md).

## Install

**Quickest:** from a clone of your repo, with the [GitHub CLI](https://cli.github.com) logged in:

```bash
curl -fsSLo install.sh https://raw.githubusercontent.com/ktaleb/mergebot/v1/install.sh
bash install.sh
```

It opens one PR with the bot's workflow and lets you paste your Claude token
into `gh`'s own prompt. Merge the PR, run the `setup` task it names, and merge
the settings PR that follows.

**By hand:** you copy one file, run one workflow and add one secret. The full
steps, with nothing assumed, are in **[docs/install.md](docs/install.md)**. In short:

1. Copy [`templates/mergebot.yml`](templates/mergebot.yml) to `.github/workflows/mergebot.yml`
   and put your CI workflow's name on the line marked `EDIT`.
2. Add `workflow_dispatch:` to your CI workflow's `on:`.
3. Add the secret `CLAUDE_CODE_OAUTH_TOKEN` (or `ANTHROPIC_API_KEY`).
4. In Actions, open **mergebot**, click **Run workflow** and pick task `setup`. It
   opens a PR with a `mergebot.yml` filled in from your repo. Read it and merge it.
5. Open a pull request and watch the board.

## Documentation

| | |
|---|---|
| [Install](docs/install.md) | Every step, including your Claude token and branch protection |
| [The board](docs/board.md) | Every section and every tick, on desktop and phone |
| [Commands](docs/commands.md) | `/mergebot …` comments on a PR |
| [Stacked PRs](docs/stacked-prs.md) | PRs that need another PR first |
| [Settings](docs/config.md) | Every key in `mergebot.yml`, with its default |
| [How it keeps you safe](docs/safety.md) | What the bot can and cannot do, and why |
| [Troubleshooting](docs/troubleshooting.md) | Each health-check line and each refusal, with the fix |
| [Costs](docs/costs.md) | Claude usage and Actions minutes |
| [Upgrading](docs/upgrading.md) · [Changelog](CHANGELOG.md) | Versions, and pinning to a commit |
| [Examples](examples/) | A small Node repo and a small Python repo, installed |

## Where it comes from

This is the merge bot that runs a private production repository, packaged so
any repo can use it. Its safety design carries over unchanged: a read-only
reviewer, a separate job that checks every fix, a never-list of paths no
automated decision covers alone, and a person's approval before a reviewed
change merges.

MIT licensed.
