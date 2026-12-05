# Commands

Everything the board's ticks do, you can also type as a **comment on the pull
request**. That's handy on a phone, or when you're already reading the PR.

The command must be the **first line** of the comment:

| Comment | What it does |
|---|---|
| `/mergebot approve` | Approves the commit the board showed as waiting for you. If the PR moved since, nothing is approved and the bot says why. |
| `/mergebot approve 3f2c9a1` | Approves that commit, if it's still the PR's head. |
| `/mergebot review` | Reviews the current head again (a full review). |
| `/mergebot fix` | Sends the PR to the auto-fixer, or to the conflict fixer when it conflicts with main. |
| `/mergebot move` | Moves a PR whose base PR has landed onto the default branch (see [stacked PRs](stacked-prs.md)). |
| `/mergebot hold` · `/mergebot unhold` | Sets or clears the `hold` label. |
| `/mergebot urgent` · `/mergebot normal` | Sets or clears the `urgent` label. |
| `/mergebot pause` · `/mergebot resume` | Pauses or resumes the whole bot (works on any PR or on the board). |
| `/mergebot train` | Runs a train now. |
| `/mergebot help` | Replies with this list. |

## What you see

- 👍 on your comment: done.
- 👎 and a reply: refused, with the reason (no write access, nothing to approve
  yet, the PR moved, …).

The bot reads new comments on every pass, so it answers within a minute or
two. Several commands sent at once are all read. None are lost, even when
GitHub folds the runs together.

## Who may

- Anyone with **write access** to the repo, for every command.
- **approve** additionally needs you to be in `approvers` when
  [`mergebot.yml`](config.md#approvers-list-of-logins-default-) names anyone.

A command from anyone else gets only a 👎, with no reply, and changes nothing.

## Approve means "the code I read"

Like the tick, an approval belongs to one commit. A new push needs a new review
and a new approval, so an approval can't be carried over to code you didn't see.
`/mergebot approve` also works only once the PR has passed its review at that
commit. You can't approve ahead of the review.
