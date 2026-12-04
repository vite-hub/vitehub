# Area docs

An area doc records what the code of one area does not say at a glance: the invariants that the area keeps, why each one exists, and what broke when a change ignored it. Read the doc of an area before you change code in that area.

## Area docs

| Doc | Area |
| --- | --- |
| [auth.md](auth.md) | `packages/auth` |
| [database.md](database.md) | `packages/database` |
| [testing.md](testing.md) | The fastest check of each package, and the CI checks that local runs miss |
| [vite-hub.md](vite-hub.md) | `packages/vite-hub` |
| [workspace.md](workspace.md) | `packages/workspace` |

The pull request that adds an area doc adds its row here.

## Sections

Each area doc has these four sections, in this order:

- **Invariants.** A rule that the code must keep, the reason, and where the code enforces it.
- **Easy to break.** A place where a correct-looking change broke the area, and the test that now catches it.
- **Rejected designs.** A design that someone used or proposed, and the reason the area does not use it. An agent proposes these designs again when the doc does not record them.
- **Fast check.** One command that checks a typical change in the area in about two minutes or less.

## Rules for an area doc

- Keep the doc at 120 lines or fewer. When the doc is longer, remove the line that the code or a test already makes clear.
- Cite a `file:line` or a pull request number (`#1234`) for each claim. A claim without a citation goes stale without a sign.
- Write each rejected design with its reason. A design without a reason looks like an oversight to the next reader.
- Write no history and no status. Write what is true now. A past failure goes in only as the reason for a rule, with its pull request number.
- When a change moves a cited line, update the citation in the same pull request.
- Use plain ASD-STE100 English, as in [AGENTS.md](../AGENTS.md).
