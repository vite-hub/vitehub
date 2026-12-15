# Components

The Console uses ui-sdk components. Docs sites use Nuxt UI with `vitehubTheme` from `packages/docs/src/vitehub-theme.ts`. Both surfaces use the same visual rules.

## Button

Use `Button` from `@ui-sdk/vue/button` with `data-variant` and `data-size` in the Console. Use `UButton` with `variant` and `size` on docs sites. Use a link for navigation.

- Use `solid` for the main action on a view. Limit it to one per view.
- Use `outline` for a secondary action such as Cancel and for text actions in table, list, and property rows. A button such as Revoke must be visible before hover. Apply the same rule to links styled as row actions.
- Use `ghost` for toolbar controls such as Refresh and for icon-only controls. Keep navigation and selection borderless.
- Use the error color for the destructive action inside the confirmation. Keep the button that opens it neutral.

Use `sm` by default, `xs` in dense rows and `md` only in a form's submit row.

```vue
<!-- Console row action -->
<Button data-variant="outline" data-size="xs" @click="askRevoke">
  <span data-slot="label">Revoke</span>
</Button>

<!-- Docs toolbar -->
<UButton icon="i-lucide-copy" variant="ghost" aria-label="Copy the command" @click="copy" />
```

## Copy

`CopyButton` from `@vite-hub/ui` for every control that copies text. It is a ghost `UButton` with the theme's `copy` icon, swaps to `copyCheck` for 2 seconds, and announces "Copied". Give an icon-only one an `aria-label` that names the thing. Pass `icon` for a resting icon of its own, such as `i-lucide-link` for a link; the check still shows after a copy. A menu item or a toast action that copies uses `useCopy()` from the same entry and confirms with a toast. Never call `navigator.clipboard` in a component.

```vue
<CopyButton :value="run.id" size="xs" aria-label="Copy run ID" />
```

## Status

`Status` from `@vite-hub/ui` for every status dot: a 6px dot in the tone's color and a label. Tones are `neutral`, `success`, `warning`, `error`, and `info`. Add `colored` only when the label is the status itself, such as "Failed", and `pulse` for a live or pending state. A dot without a visible label keeps an `sr-only` text beside it. Never draw a dot with `rounded-full` and a `bg-*` class.

```vue
<Status tone="success" label="Connected" />
```

## Tabs

`UTabs` for every set of views that share one place, from the Console to a code group in the docs. The theme makes them underline tabs: the label is `text-muted`, the active label `text-highlighted` with a 1px line under it, and the line slides. Do not pass `variant="pill"`; a segmented pill is not part of the system.

```
Switch between views of the same thing (Terminal / Agent prompt)?  → UTabs
Pick one value for a form (a host, a region)?                      → URadioGroup
Turn one thing on or off?                                          → USwitch
Filter a list (All / Errors / Warnings)?                           → UTabs with :content="false"
```

```vue
<!-- Correct -->
<UTabs v-model="mode" :items="modeItems" :content="false" />

<!-- Incorrect: a hand-made tab strip -->
<div role="tablist"><button role="tab" :aria-selected="mode === 'command'">Terminal</button></div>
```

## Badge

`UBadge` for a short label beside a name: a status, a count, a version. Default is `variant="subtle"`, `color="neutral"`. Use a status `color` (`success`, `warning`, `error`, `info`) only when the badge is a status. Never use a badge for a button or a link.

## Text fields

`UInput`, `UTextarea`, `USelect`, `USelectMenu`, `UInputMenu`. Wrap them in `UFormField` for the label, the hint, and the error. On focus the frame turns blue; never add a ring. Fields are 16px on touch screens, so iOS does not zoom.

## Checkbox and radio

`UCheckbox` and `URadioGroup`. `variant="card"` with `indicator="end"` for a choice that needs a description, such as a host or a feature. The focused box gets the ring; the card does not get a second one.

## Card and list

`UCard` for a framed group of related content with a header or footer. `UPageCard` in a `UPageGrid` for a link to another page with an icon, a title, and a description; the card draws one ring in its own shape. A list of rows is not a set of cards: use a `divide-y divide-default` list with `hover:bg-elevated` rows. The landing primitive grid is a hairline grid and stays hand-built.

## Alert

`UAlert` for a notice inside a page or a panel: a failed load, a missing permission, a setting that blocks the next step. The theme makes it compact and neutral. Pass `color="error"` or `color="warning"` only when the notice is that status. A page that has nothing to show uses `UEmpty`, not an alert.

## Empty state

`UEmpty` for every empty list, panel, or search result: a title that names what is missing, one line on how to add it, and the action. Size it like the filled state, so adding the first item moves nothing.

## Floating surfaces

`UDropdownMenu` for actions, `UPopover` for content, `UTooltip` for a label of an icon-only control, `UModal` for a task that blocks the page. The theme gives them the 12px radius, the floating surface, and the layered shadow, and dialogs are 448px wide. Menus open at once. A tooltip rises from behind its trigger, as [Motion](motion.md) says. Only a dialog that shows a diff or a picker sets a wider `content`.

## Keyboard keys

`UKbd` for every shortcut. Size `sm` beside 12px text, `md` beside 14px text.

## Icons

Use the ViteHub set (`i-vitehub-*`) for Server Primitives and docs areas, and Lucide (`i-lucide-*`) for other interface icons. The docs draw both on a 24px grid with a 1.5px stroke, round caps, and round joins. Add a missing primitive icon to `packages/icons`. Brand logos come from Simple Icons (`i-simple-icons-*`). Never mix in another icon set.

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
An icon, such as i-lucide-x or i-vitehub-kv          → Icon from console-icon.vue, not UIcon
A time, a duration, a number, a size, or initials    → client/format.ts
```

Times and numbers are formatted in English, the language of the Console, so a table reads the same for every user.
