# The board

One pinned issue, **🚆 mergebot board**, is the only place you watch and steer
the bot. The bot redraws it on every pass. Tick a box and the bot acts within a
minute or two, because a tick wakes it.

It works in the **GitHub phone app**: open the repo, then Issues, then the
pinned board, and tap a box.

**Only people with write access steer the bot.** The bot checks who made each
edit. A tick from anyone else is undone, and the board says so.

## Top

- **Pause the bot.** While ticked, nothing is reviewed, fixed or merged. A train
  already running is left as it is. Untick to resume.
- **Run a train now.** Boards the ready PRs at once. This also works while the
  bot is paused, for a single train.

## Needs you

Decisions only. Each line names the PR, says why it is there and offers only
the ticks that work right now.

| What it says | Tick | What happens |
|---|---|---|
| passed review: tick **approve** | **approve** | Records your approval **for the commit the board showed**. If the PR gets a new commit, the approval doesn't carry over: review and approval happen again. |
| red / review failed | **fix it** | Sends the PR to the auto-fixer, even after two tries or when the head was tried before. |
| conflicts with main | **fix it** | Sends it to the conflict fixer. |
| the review didn't finish / failed 3 times / request lost | **review again** | A full review of the current head, even if it already has a verdict. |
| changes a workflow file: press Merge yourself | – | GitHub doesn't let the bot's token change workflow files, so merge this one with the PR's own Merge button. |
| comes from a fork | – | The bot never acts on a fork. Review and merge it yourself. |
| ⚠️ health lines | – | Something in the setup is wrong. The line says what to do. |
| ❌ the last run failed | – | The bot crashed on its last pass, with a link to the log. It tries again on the next pass. |

## On the platform

The train in flight: which PRs are on it and where its CI run is.

## Boards next

PRs that passed everything and wait for the next train. Each has:

- **urgent**: first in every queue (review, fixes, trains). Sets the `urgent`
  label.
- **hold**: never boards, and the bot leaves it alone. Sets the `hold` label.

The labels themselves work too. Adding `hold` on the PR page is the same as
ticking it here.

## The bot is on it

Being reviewed, being fixed, checks running, on the train. Nothing for you to
do.

## Drafts, held, waiting on the author

Collapsed. Drafts are never touched, because a draft means unfinished.

## Last departures

The last ten trains that landed, with their PRs and the commit main moved to.

## The footer

Today's spending against the daily budgets (UTC days).
