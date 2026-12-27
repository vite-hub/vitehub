---
title: Agent Session
description: "Show an Agent session with a timeline, details card, and a panel of inspection surfaces."
navigation.order: 26
navigation.group: Chat
icon: i-ph-layout-light
---

`AgentSession` gives a session a header, a centered timeline, a details card, and a resizable right panel. The panel is a [Workbench](/docs/ui/workbench), which you can also use on its own. The layout follows [T3 Code](https://github.com/pingdotgg/t3code), under its MIT license. Your app owns session data and the content of each surface.

::example{name="AgentSessionExample" kit height=30 flush}
::

## Installation

[Set up the registry](/docs/ui/installation#install-from-the-registry) to copy the example and its components into your app.

::ui-registry{name="agent-session"}
::

### Vue package

Import the components and package styles as described in [Installation](/docs/ui/installation):

```ts
import { AgentSession, AgentSessionDetailsRow, AgentSessionDetailsSection, AgentSessionTimeline } from "vite-hub/ui";
import "vite-hub/ui/styles.css";
```

To own the source, add the registry item instead: `npx shadcn-vue@2.9 add @vitehub/agent-session`. It writes the parts to `components/vitehub/agent-session/` and adds the `@vitehub/markdown` item for the Markdown of assistant turns.

## Usage

```vue
<script setup lang="ts">
import { ListTree } from "@lucide/vue";
</script>

<AgentSession
  title="Update the docs"
  :surfaces="[{ id: 'trace', label: 'Trace', icon: ListTree, shortcut: 't' }]"
  storage-key="my-app:session-layout"
>
  <AgentSessionTimeline :items="items" />
  <template #details>
    <AgentSessionDetailsSection title="Session">
      <AgentSessionDetailsRow label="Status" value="Completed" />
    </AgentSessionDetailsSection>
  </template>
  <template #surface-trace>Trace content</template>
</AgentSession>
```

The default slot scrolls with the timeline. Put a timeline that owns its scrolling in the `body` slot instead. `heading` replaces the title and subtitle; put `AgentSessionTitle` in it for the default title style; `actions` adds header actions. `details` fills the card, which becomes a popover when space is limited. Each surface uses `surface-<id>`, or the fallback `surface` slot with `{ surface }`.

Use `v-model:surface`, `v-model:panel-open`, and `v-model:maximized` to connect the view to a router. `defaultSurface`, `defaultPanelOpen`, and `defaultMaximized` set the first values when you do not control them. Controlled values take priority over saved layout values. Without these props, the layout owns its state. `storageKey` retains the panel width, open tabs, selected surface, panel state, and details card state in local storage. Surface shortcuts work while the empty panel has focus. The component instance exposes `openSurface(id)`, `closeSurface(id)`, and `togglePanel()`.

`AgentSessionTimeline` accepts `AgentSessionItem[]`: user and assistant turns have `id`, `type`, and `text`; work turns have `entries`; dividers have `label`. Override a turn with an `item-user`, `item-assistant`, `item-work`, or `item-divider` slot, each receiving `{ item }`. The `work-detail` slot receives `{ entry }` and renders an open work row, for example an edit as a diff. Rows open only when the entry has `detail`. When the slot renders nothing for an entry, the row shows `detail` as plain text.

`AgentSessionWorkGroup` folds `AgentSessionWorkEntry[]` behind a summary. Entries have `id`, `kind`, and `label`, with optional `preview`, `detail`, `status`, and `trailing`. Kinds are `command`, `edit`, `read`, `search`, `web`, `mcp`, `skill`, `thinking`, `plan`, and `tool`; status is `running`, `error`, or `done`. Its `detail` slot works like the timeline's `work-detail` slot.

## Accessibility

Header controls have accessible names and pressed states. Surface tabs expose their selected state. The panel width can be changed with the keyboard on its separator. On a narrow column the details card is a native popover over the body's top end corner: Escape or a click outside closes it. Long user turns and work groups expose expanded states on their buttons.

## API Reference

### AgentSession

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `title` | `string` | Required | Session heading. |
| `subtitle` | `string` | | Secondary heading text. |
| `provider` | `string` | | Harness id of the session, such as `codex`, `claude-code`, `gemini`, or `opencode`. The header shows its name and mark; an unknown id shows as written with a neutral mark. `agentSessionProviderLabel(id)` returns the name. |
| `surfaces` | `AgentSessionSurface[]` | `[]` | Panel surfaces, each with `id`, `label`, `icon` (a component, such as a Lucide icon), and optional `shortcut`. |
| `storageKey` | `string` | | Local storage key for the layout. |
| `defaultPanelOpen` | `boolean` | `false` | Initial panel state without stored or controlled state. |
| `defaultDetailsClosed` | `boolean` | `false` | Starts the inline details card closed. |
| `defaultSurface` | `string \| null` | `null` | Initial surface without stored or controlled state. `null` shows the launcher. |
| `defaultWidth` | `number` | `560` | Initial panel width in pixels. |
| `surface` | `string \| null` | | Controlled surface; `null` shows the launcher. |
| `panelOpen` | `boolean` | | Controlled panel visibility. |
| `maximized` | `boolean` | | Controlled panel maximization. |
| `defaultMaximized` | `boolean` | `false` | Initial panel maximization without stored or controlled state. |

#### Events

| Event | Payload | Description |
| --- | --- | --- |
| `update:surface` | `string \| null` | Selected surface changed. |
| `update:panelOpen` | `boolean` | Panel visibility changed. |
| `update:maximized` | `boolean` | Panel maximization changed. |

### AgentSessionDetailsSection

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `title` | `string` | | Heading above the default slot. |

### AgentSessionDetailsRow

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `label` | `string` | | Row label, replaced by the default slot when supplied. |
| `value` | `string \| number` | | Row value, replaced by the `value` slot when supplied. |
| `href` | `string` | | Link destination. An `onClick` handler makes a button when no link is set. |
| `tone` | `"neutral" \| "success" \| "warning" \| "error" \| "info"` | `"neutral"` | Value color. |
| `title` | `string` | | Browser tooltip. |

#### Slots

| Slot | Description |
| --- | --- |
| `icon` | The row icon, such as a Lucide icon. |
| `default` | Replaces `label`. |
| `value` | Replaces `value`. |

### AgentSessionTitle

The default heading of the session, for a custom `heading` slot.

### AgentSessionTimeline

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `items` | `AgentSessionItem[]` | Required | Session turns in display order. |

### AgentSessionWorkGroup

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `label` | `string` | | Summary text; otherwise shows the step count. |
| `entries` | `AgentSessionWorkEntry[]` | Required | Tool calls in display order. |
| `defaultOpen` | `boolean` | `false` | Initial expanded state. |
