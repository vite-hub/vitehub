---
title: Tool List
description: "Render Agent tool contracts with labels, schemas, MCP origin, and call counts."
navigation.order: 35
navigation.group: Agent work
icon: i-lucide-wrench
---

`ToolList` shows a list of tool contracts (what each tool takes and returns). Use it to show which tools an Agent had and which it used. The inspectors and the Capability reference pages in these docs use it.

::example{name="ToolListExample" kit height=20}
::

## Installation

[Set up the registry](/docs/ui/installation#install-from-the-registry) to copy the example and its components into your app.

::ui-registry{name="tool-list"}
::

### Vue package

Install `@vite-hub/ui` as [Installation](/docs/ui/installation) shows. `vite-hub/nuxt` auto-imports the component. In Vue with Vite, import it (and `AgentToolInspection`) from `vite-hub/ui`:

```ts
import { ToolList, type AgentToolInspection } from "vite-hub/ui";
```

## Usage

```vue
<template>
  <ToolList :tools="configuration.tools" :calls="{ search_meals: 3 }" @select="({ tool }) => showFirstCall(tool.name)" />
</template>
```

A tool with a description or schemas expands to show them (with a table of input fields), and MCP tools show their server and original tool name.

## Contracts Without Usage

Leave out `calls` to show only the contracts, such as for a build-time reference.

::example{name="ToolListContractsExample" kit height=16}
::

## Call Counts

- Without `calls`, rows show no usage.
- With `calls`, a used tool shows **n calls**. An unused tool shows a dash named **Not used**.
- The count is a button only when you listen to `select`. Selecting it does not toggle the row.

## Accessibility

- Tools with details use native `<details>` disclosures.
- The call count button has the name **n calls, show the first call**.

## API Reference

### ToolList

Renders tool contracts with optional call counts.

#### Props

| Prop    | Type                                 | Default  | Description                                  |
| ------- | ------------------------------------ | -------- | -------------------------------------------- |
| `tools` | `readonly AgentToolInspection[]`     | Required | The tool contracts. |
| `calls` | `Readonly<Record<string, number>>`   |          | Call counts by tool name.                    |

#### Slots

| Slot      | Scope      | Description                                                   |
| --------- | ---------- | ------------------------------------------------------------- |
| `icon`    | `{ tool, icon }` | Draws the icon of a tool that has `icon`. Without it, rows show no icon. |
| `chevron` |            | Replaces the chevron of an expandable row.                    |

#### Events

| Event    | Payload        | Description                                       |
| -------- | -------------- | ------------------------------------------------- |
| `select` | `{ tool }`     | The call count of a used tool was selected. |

#### Types

```ts
import type { AgentInspectionValue } from "vite-hub/ui"

interface AgentToolInspection {
  name: string;
  /** Short past-tense label from the tool's title, for example "Searched meals". */
  label?: string;
  /** Iconify icon name, for example "i-lucide-database". */
  icon?: string;
  description?: string;
  inputSchema?: AgentInspectionValue;
  outputSchema?: AgentInspectionValue;
  mcp?: { server: string; name: string };
  /** Capability that registered this tool, when known. */
  capabilityId?: string;
}
```

`ToolList` does not draw icon names itself. Pass an `icon` slot, such as `<template #icon="{ icon }"><UIcon :name="icon" /></template>`, with an icon component from your app.

## Related

See [Console](/docs/console) (grouping tools of a run by Capability) and [Code block](/docs/ui/code-block).
