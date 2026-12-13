# Fork spali/mcp-commonplace

Personal deployment fork of [boscofoulsham/mcp-commonplace](https://github.com/boscofoulsham/mcp-commonplace).

## Branches

- `main`: tracks upstream `main` unchanged.
- `feat/*`, `fix/*`: one generic change each, branched from upstream `main`, meant as upstream pull requests.
- `spali`: what is deployed. Upstream `main` plus the feature branches merged in, plus this file.
- Tags `<upstream-tag>-spali` mark deployed states.

## Principle

Fork-only changes are kept to a minimum: only this file, plus configuration through GitHub Actions variables and secrets. Everything else matches upstream, so syncing stays simple. Generic changes go upstream as pull requests from the `feat/*` and `fix/*` branches.

## Updating from upstream

1. `git fetch upstream`, then fast-forward `main` to `upstream/main`.
2. Review the upstream diff (security-relevant: `src/worker/`, `src/store/github.ts`, `package.json`, `package-lock.json`, `.github/workflows/`).
3. Rebase or merge each open feature branch; drop the ones upstream merged.
4. Merge `main` and the feature branches into `spali`; CI must pass; deploy through the deploy workflow.

Configuration lives in GitHub Actions variables and secrets, never in this repo.
