# Examples

Two tiny repos with mergebot installed, so you can see every file in place.
Copy the files into a repo of your own; nothing else is needed but the secret.

| | |
|---|---|
| [node/](node/) | `npm test`, one CI job named `test` |
| [python/](python/) | `pytest` and `ruff`, two CI jobs |

Each folder holds:

- `.github/workflows/ci.yml`: the CI, with `workflow_dispatch:` added;
- `.github/workflows/mergebot.yml`: the template, with the `EDIT` line filled in;
- `mergebot.yml`: the settings setup would propose.
