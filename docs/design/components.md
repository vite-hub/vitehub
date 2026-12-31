# Components

Use the controls from `@vite-hub/ui` and the tokens from `@vite-hub/kit`. For interactions the shared controls do not cover, use UI SDK. Use native HTML for simple controls. The Console and Docs follow the same visual rules.

## Button

Use `Button` for actions and `NuxtLink` for links in Docs. Pass `to` to `Button` for a link that looks like a button. Console views that still use `Button` from `@ui-sdk/vue/button` set `data-variant` and `data-size` instead of the props.

- Give the main action on a view the default solid style. Limit it to one per view.
- Use `variant="outline"` for a secondary action such as Cancel and for text actions in table, list, and property rows. A button such as Revoke must be visible before hover. Apply the same rule to links styled as row actions.
- Use `variant="ghost"` for toolbar controls such as Refresh and for icon-only controls. Keep navigation and selection borderless.
- Use `color="error"` for the destructive action inside the confirmation. Keep the button that opens it neutral.

`Button` renders `md` when you pass no size. Use `sm` in toolbars and rows, `xs` in dense rows and `md` in a form's submit row. The kit sets icons to 14px in `xs` and `sm`, 16px in `md` and 18px in `lg`. Give each icon-only button an accessible name.

```vue
<!-- Console row action -->
<Button data-variant="outline" data-size="xs" @click="askRevoke">
  <span data-slot="label">Revoke</span>
</Button>

<!-- Docs toolbar -->
<Button variant="ghost" aria-label="Search docs" @click="open = true">
  <template #icon><Icon name="i-lucide-search" /></template>
</Button>
```

## Copy

`CopyButton` from `@vite-hub/ui` for every control that copies text. It is a ghost `Button` with the theme's `copy` icon, swaps to `copyCheck` for 2 seconds, and announces "Copied". Give an icon-only one an `aria-label` that names the thing. Pass `icon` for a resting icon of its own, such as `i-lucide-link` for a link; the check still shows after a copy. A menu item or a toast action that copies uses `useCopy()` from the same entry and confirms with a toast. Never call `navigator.clipboard` in a component.

```vue
<CopyButton :value="run.id" size="xs" aria-label="Copy run ID" />
```

## Status

`Status` from `@vite-hub/ui` for every status dot: a 6px dot in the tone's color and a label. Tones are `neutral`, `success`, `warning`, `error`, and `info`. Add `colored` only when the label is the status itself, such as "Failed", and `pulse` for a live or pending state. A dot without a visible label keeps an `sr-only` text beside it. Never draw a dot with `rounded-full` and a `bg-*` class.

```vue
<Status tone="success" label="Connected" />
```

## Tabs

Use `TabList` to switch an existing view between modes. Give the list a name. For a set of tabs with separate panels, use the UI SDK tabs and panels together.

```vue
<TabList v-model="mode" :items="modeItems" aria-label="Command format" />
```

## Badge

Use the kit badge for short labels such as a count or version. Reserve status colors for status information.

## Text fields

Use a native field for plain text and the UI SDK combobox for a searchable list. Associate each field with its label, hint and error. The theme draws the focus ring. Set the font size to at least 16px on touch screens.

## Checkbox and radio

Use a checkbox to turn an option on or off. Group radio buttons under one legend when only one option can be active.

## Card and list

Use a list for related items. A card that leads to another page has one link and one focus ring.

## Alert

Show a failed load next to the affected content. Keep usable results and the user's input. Announce the failure once and give a recovery action when one is available.

## Empty state

Use `Empty` from `@vite-hub/ui` for a list, panel or search with no results. Name what is missing and help the reader take the next step.

## Floating surfaces

Use `Tooltip` from `@vite-hub/ui` for a hint. Use UI SDK menus for actions, popovers for content and dialogs for tasks that block the page. Return focus to the trigger on close.

## Keyboard keys

Use `kbd` for shortcut labels. Hide keyboard hints on touch screens when the same control has a tap target.

## Icons

Use the ViteHub set (`i-vitehub-*`) for Server Primitives and docs areas, and Lucide (`i-lucide-*`) for other interface icons. Both have a 24px grid, a 1.5px stroke, round caps, and round joins, everywhere. Only the mark of a checkbox or a step uses 3, because it is very small. `@vite-hub/ui/styles.css` sets the stroke of Lucide icons, so do not set it on an icon. Add a missing primitive icon to `packages/icons`. Brand logos come from Simple Icons (`i-simple-icons-*`). Never mix in another icon set.

Use one icon for one action:

| Action | Icon |
| --- | --- |
| Open in a new tab | `i-lucide-external-link` |
| Open another page of the same app | `i-lucide-arrow-up-right` |
| Open settings | `i-lucide-settings` |
| Reload or try again | `i-lucide-refresh-cw` |
| Reset or reopen | `i-lucide-rotate-ccw` |
| Start a new chat | `i-lucide-square-pen` |

## Console parts

Use `vitehub-console-page` once below the page header or toolbar. It leaves 8px above the content and 16px at each side, or 24px at each side on wider screens. Use gaps between sections. Full-width pages that need the same top spacing can use `--vh-console-page-top`.

The Console builds its pages from a few parts in `packages/vite-hub/src/console/runtime/components`. Use them before you write markup:

```
A heading inside a page, with a count or actions     → ConsoleSection
Label and value pairs                                → ConsolePropertyList
Numbers side by side (totals, sizes, counts)         → ConsoleStatGrid
A list of events with Refresh and Load older         → ConsoleActivityFeed
Confirm a change, or a destructive action            → ConsoleConfirm
A loading, error, or empty section                   → ConsoleState
Inline code, a name, or a path                       → ConsoleCodeText
An icon, such as i-lucide-x or i-vitehub-kv          → Icon from console-icon.vue
A time, a duration, a number, a size, or initials    → client/format.ts
```

Times and numbers are formatted in English, the language of the Console, so a table reads the same for every user.
