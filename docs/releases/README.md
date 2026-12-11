# Release Notes Format

Store curated ViteHub release notes at `docs/releases/vX.Y.Z.md`. The docs build reads these files for the `/releases` page. Adding a file here does not publish a GitHub release. The GitHub release workflow uses curated notes from the verified release commit when available. It falls back to the release PR changelog, then to GitHub-generated notes.

## Frontmatter

```yaml
---
version: v0.11.0
date: 2026-12-10
title: Portable handles, date instants, and runtime bundle cuts
highlights:
  - Short summary of a user-visible change.
breaking:
  - primitive: database
    summary: Run every Postgres Database on in-memory PGlite in app tests.
    action: manual
---
```

- `version`: semver tag matching the file name (`vX.Y.Z`).
- `date`: release date in `YYYY-MM-DD`.
- `title`: plain-English release title.
- `highlights`: short user-visible summary items.
- `breaking`: list of breaking changes (use `[]` when there are none). Each entry declares:
  - `primitive`: a valid primitive or surface id from `docs/scripts/releases.mjs`.
  - `summary`: plain-English description of what changed.
  - `action`: `codemod`, `manual`, or `none`.
  - `codemod`: required command when `action` is `codemod`.
  - `docs`: optional path on `vitehub.dev`.

## Sections

Use these `##` headings in the Markdown body:

- `## Enhancements`
- `## Fixes`
- `## Performance`
- `## Refactors`

Prefix scoped entries with `**primitive**:` so `/releases` can filter them by primitive.

## Scripts

Generate a draft from git history:

```sh
node docs/scripts/generate-release-notes.mjs --version v0.12.0 --from v0.11.0 --to HEAD --write
```

Validate all release files:

```sh
node docs/scripts/check-releases.mjs
```
