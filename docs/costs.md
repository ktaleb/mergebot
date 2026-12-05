# Costs

## Claude

Every Claude call runs on **your** token: the repo secret
`CLAUDE_CODE_OAUTH_TOKEN` (your Claude plan) or `ANTHROPIC_API_KEY` (pay per
token). Nobody else's account is ever used.

| What | Claude sessions |
|---|---|
| A review | 1 (a delta review is a short one; a large PR is one per piece) |
| A conflict fix | 1 |
| An auto-fix | 1 |
| Setup | 1 tiny call to test the token |
| The loop | **none** |

The daily `budgets` in `mergebot.yml` cap how many run (20 reviews, 5 conflict
fixes and 4 auto-fixes a day by default). On a Claude plan, these share your
plan's usage limits with everything else you use Claude for.

## GitHub Actions

**Public repos: free.**

**Private repos** use your account's included minutes (2,000 a month on the
free plan). Each job is billed rounded up to the minute:

| What | Minutes, roughly |
|---|---|
| A loop pass | 1 |
| A review | 5–10 |
| A conflict fix | 5–15 (it runs your checks once) |
| An auto-fix | 10–25 (it runs your checks twice) |
| A train | your CI's own time, once per train |

The loop wakes on the hourly schedule and on events, so plan on about 720
minutes a month for the schedule alone. To save minutes, run it less often by
editing the `cron:` line in `.github/workflows/mergebot.yml`. Every three hours
is `'17 */3 * * *'`. The bot still wakes whenever CI finishes or you tick
the board.

CI the bot starts itself (a train, or after a fix) is watched by a small job
that waits for it and then wakes the bot, because GitHub sends no "CI
finished" event for runs the bot started. That job uses about as many minutes
as the CI run it waits on.

CI the bot starts itself (a train, or after a fix) is watched by a small job
that waits for it and then wakes the bot, because GitHub sends no "CI
finished" event for runs the bot started. That job uses about as many minutes
as the CI run it waits on.
