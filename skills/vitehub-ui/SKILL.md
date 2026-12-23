---
name: vitehub-ui
description: Use before building or refactoring Vue/Nuxt UI in ViteHub, Drop, or apps on the ViteHub stack, to pick the shared `@vite-hub/ui` layout structures, document headers, sessions, editors, and controls instead of reimplementing them.
---

# ViteHub UI

Use `@vite-hub/ui` structures and controls before building local equivalents. Keep product wording, data fetching, routes, and permissions in the consumer. Keep reusable layout, focus, and interaction in `@vite-hub/ui`.

## Structures

| Structure | Import | Use when |
| --- | --- | --- |
| `PrimitiveRailLayout`, `PrimitiveRail` | `@vite-hub/ui/primitive-rail` | App-level left icon rail + optional section sidebar + main content. |
| `Workbench` | `@vite-hub/ui` | Main screen on the left + resizable right-side tabbed slideover panel (Live preview, Outline, History, Diff, Files) with a `+` tab menu and collapse. |
| `AgentSession` | `@vite-hub/ui` | Agent run timeline paired with session details card and right-side tabbed inspector panel. |
| `DocumentHeader`, `DocumentHeaderRow` | `@vite-hub/ui` | Document title (`<h1>` or editable title slot) + primary metadata rows + top-right `#actions` slot (`Publish`, `Copy`) + smooth `See more` / `See less` expandable secondary metadata. |
| `PullRequestView` | `@vite-hub/ui` | One pull request: title, number, state, branches, checks, reviewers, labels, and a review box on top that emits `submit`. The app fetches and writes. |
| `TicketView` | `@vite-hub/ui` | One ticket of any tracker: state among its ordered states, assignees, priority, labels, linked pull requests, and a checklist. `canSetState` and `canCheck` turn on the controls. |
| `ActivityTimeline` | `@vite-hub/ui` | Events of a pull request, a ticket, comments and checks in one list by time, grouped by day. `mergeActivity()` merges the lists. |
| `LineChart` | `@vite-hub/ui` | Lines over time with a tooltip that follows the pointer and the arrow keys. `dashedFrom` draws a projection, `bands` shade a range, `markers` draw lines and dots. |
| `DocumentEditor` | `@vite-hub/ui` | Page that edits one Markdown document: `DocumentHeader` (title, top-right `#actions`, `#properties`, `#more`) above the editor in the default slot (`MarkdownEditor` or your own), with a Visual / Markdown switch (`source-toggle`). Use it before composing the two by hand. |
| `WorkspaceShell`, `Workspace` | `@vite-hub/ui/workspace` | Interactive code playground or tutorial (file tree, editor, terminal, preview). |

## Use the same panel as Agents

Pass the available tabs to `Workbench` as `surfaces`. Give each surface a stable `id`, a label and an icon. Use `pinned: true` for tabs that stay open. The built-in + button lists the remaining surfaces. Set `home` to a surface ID to show surfaces in the main area as columns of tabs; `putSurface(id, place)` moves one and `locateSurface(id)` finds it. People can also drag a tab to another tab strip, the side of a column, the panel, or out to a window with `floatable`.

Render each tab in its `#surface-<id>` slot. Use `v-model:panel-open` and `v-model:surface` when a route controls the panel. Call `openSurface(id)` from a shortcut or button outside the panel.

## Add a component

Follow `packages/ui/contract/CONTRACT.md`. Register the component in the registry and the package exports. Run `pnpm --filter @vite-hub/ui run contract:api` and include the updated contract.
