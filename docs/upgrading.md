# Upgrading

Your `.github/workflows/mergebot.yml` names a version in two places on every
job:

```yaml
    uses: ktaleb/mergebot/.github/workflows/loop.yml@v1
    with: { kit_ref: v1 }
```

Keep them the same. `uses:` picks the workflow, and `kit_ref` picks the scripts
it runs.

## `v1`: follow compatible changes

`v1` is a tag that moves to each compatible release, which brings fixes and
improvements without changes to your settings or this file. Most repos should
use it.

## A commit SHA: change nothing until you choose

For the strictest setup, pin both to a full commit SHA from this repo's
history:

```yaml
    uses: ktaleb/mergebot/.github/workflows/loop.yml@3f2c…(40 hex)
    with: { kit_ref: 3f2c…(40 hex) }
```

Nothing changes until you edit the SHA. Read the changelog first.

## `v2` and later

A version that needs a change to your settings or to this file gets a new major
tag. The release notes say exactly what to change. `v1` keeps working until
you move.

## After any upgrade

Run **setup** once (Actions → mergebot → Run workflow → `setup`). Its health
check confirms the new version is happy with your repo.
