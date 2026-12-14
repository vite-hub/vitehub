# Release Notes Format

Store curated ViteHub release notes at `docs/releases/vX.Y.Z.md`. The docs build reads these files for the `/releases` page. Adding a file here does not publish a GitHub release. The weekly release requires valid notes for the version before it tags the merge commit. Publication from a tag without curated notes falls back to the release PR changelog, then to GitHub-generated notes.

## Frontmatter

```yaml
---
version: v0.11.0
date: 2026-12-10
title: Run SQL without opening a transaction
pullRequest: 6625
example:
  primitive: database
  result: The query returns one row with the value 1.
  language: ts
  code: |-
    const rows = await db.$query("select 1")
highlights:
  - Use db.$query() for a single query on Postgres, SQLite, libSQL or D1.
breaking:
  - primitive: database
    summary: Seed test data in PGlite. App tests now run each Postgres database in memory. (#6581)
    action: manual
---
```

- `version`: semver tag matching the file name (`vX.Y.Z`).
- `date`: release date in `YYYY-MM-DD`.
- `title`: plain-English release title.
- `pullRequest` links the full release PR from both summaries. Leave the complete changelog in that PR.
- `example` shows up to eight lines of TypeScript (`ts`) or shell (`sh`). Name a `primitive` present in the detailed notes. Write an observable `result` in one line of at most 180 characters and check it against the release. Omit the example if it does not help.
- Use `demo: etag` for conditional requests with Compress. It runs `notModified` locally. Use `demo: retry` for the Console example of a failed event listener. It simulates a retry with sample data. Leave `demo` empty for other changes. Add a new demo only for a task a reader can try with sample data, no account and no side effects. Keep the copyable code and result available without motion.
- Write one entry per release. Lead with one concrete outcome. The first of one to four `highlights` shows when it helps. Limit each to one line of up to 180 characters. Skip the example for fixes that need no demonstration.
- Share a focused history using `/releases?for=database` or `/releases?for=database,kv&breaking=1`. Reuse the scoped entries below for every view.
- Put each migration in `breaking`, including migrations in fixes without a `!`. The timeline shows the count. The migration guide opens the same entries filtered by primitive. The validator rejects a release-wide `upgrade` field.
- `breaking`: list of breaking changes (use `[]` when there are none). Each entry declares:
  - `primitive`: a valid primitive or surface id from `docs/scripts/releases.mjs`.
  - `summary`: say who needs to act and what to do. Name the exact option or command. End with the PR number.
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

Generate the notes in a checkout of the reviewed release candidate, with dependencies installed and the previous tag available. For example, to reproduce the v0.12.0 draft without writing a file, run

```sh
node docs/scripts/generate-release-notes.mjs --version v0.12.0 --from v0.11.0 --to v0.12.0 --date 2026-12-12 --pr 6812 --codex
```

With `--codex`, the local Codex CLI uses GPT-6.3 Astra at `xhigh` in a read-only sandbox. It writes the headline, example, highlights and migration instructions by PR number. Git history supplies each primitive and the detailed entries. Check the instructions for every breaking commit and any fixes that change stored data, permissions or configuration. A breaking commit without a generated instruction keeps its subject for you to edit. Omit `--codex` for a draft from commit titles alone.

For a new release, use its tag and PR number, omit `--to` to read HEAD, and add `--write`. Check the example and migration steps against that version. Run the validator for the candidate version and submit the Markdown file in a separate PR to `main`. Do not add a commit to the generated release branch. The [release workflow](../../CONTRIBUTING.md#releases) refreshes that branch from `main` and dispatches CI on the updated head. The site and GitHub use the same summary. Updating the file later only changes the site.

```sh
node docs/scripts/check-releases.mjs --tag vX.Y.Z
```
