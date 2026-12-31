# Tokens

All values are in `packages/kit/src/styles/tokens.css`. The docs theme, `packages/docs/runtime/theme/vitehub.css`, has the same values for Nuxt UI. Use the semantic utility or variable. Never use the value behind it, and never use a Tailwind palette color.

The colors and the radius that shadcn/ui has a name for, such as `--background`, `--foreground`, `--muted`, `--border`, `--ring`, and `--radius`, are set under that name, and the `--ui-*` and `--vh-*` tokens read them. An app overrides those names. Components still use the Nuxt UI utilities and the `--ui-*` and `--vh-*` variables, not the shadcn/ui names.

## Text

```
Is it the name of the thing, a heading, or the selected item?  → text-highlighted
Is it body text?                                               → text-default (no class)
Is it a description under a name?                              → text-muted
Is it meta: a time, a count, a type, an empty value?           → text-dimmed
Is it a status (error, warning, success, info)?                → text-error / text-warning / text-success / text-info
```

Every tone keeps 4.5:1 on the page and on `bg-muted` and `bg-elevated`, so dimmed text is still readable. Do not add `opacity-*` to text to make it lighter: that drops it below 4.5:1. The status text classes use darker shades than the dots and fills, because the 500 shades are only 2.1:1 to 3.8:1 on white.

## Backgrounds

```
The page                                    → bg-default (no class)
A sidebar, a rail, a code block             → bg-muted
A hovered row, a selected item, a well      → bg-elevated
A pressed or active control                 → bg-accented
The primary button                          → handled by Button, do not set
A menu, popover, or tooltip                 → handled by the theme: --vh-floating
```

Dark mode is its own palette: the page is `oklch(0.145 0 0)` and surfaces are white at 5% to 8% alpha. Never write `dark:` color variants; the tokens already switch.

## Borders

A border tells the reader what belongs together and what can be used. Three strengths do three jobs:

```
Is it the frame of a box, or a line between parts of the page?  → border-default   (--ui-border, --vh-border)
Is it a line between rows inside a framed box?                  → border-muted     (--ui-border-muted)
Is it the frame of something you can type in or press?          → border-accented  (--ui-border-accented, --vh-border-accented)
```

Never mix a border color with transparent to get a fourth strength: a reader cannot tell 60% from 80%. A border can mix in a status color when the box has that status. Borders are 1px. Use no border when space alone separates two parts. Do not use a border and a shadow on the same box: floating surfaces get `--vh-shadow-floating`, which includes its own hairline.

## Radius

`--ui-radius` reads `--radius`, which is 0.25rem. Nuxt UI multiplies it, so these are the only radii:

| Class | Size | Use |
| --- | --- | --- |
| `rounded-sm` | 4px | Small marks: keys, inline code, checkboxes, controls inside a control |
| `rounded-md` | 6px | Buttons, every kind of field, tabs, badges, rows, menu items |
| `rounded-lg` | 8px | Cards, code panels, framed lists |
| `rounded-xl` | 12px | Menus, popovers, dialogs, toasts |
| `rounded-full` | | Avatars, status dots, and round icon buttons only |

The corner says what a thing is, so things with the same job share one: a select, a date field, and a text field in one form are all 6px. A box inside a framed box uses the next smaller step. Use `rounded-none` only for a row that fills a box which already clips its corners. Never use `rounded-2xl` or `rounded-[…]`.

The items in `packages/ui/registry` are copied into other apps, so they never write a size. They read `--vh-radius`, which is 8px, and follow the `--radius` of the app:

```css
border-radius: calc(var(--vh-radius) * 0.5);  /* 4px */
border-radius: calc(var(--vh-radius) * 0.75); /* 6px */
border-radius: var(--vh-radius);              /* 8px */
border-radius: calc(var(--vh-radius) * 1.5);  /* 12px */
```

## Spacing

Space shows what belongs together: parts that are close are one thing, and parts that are far apart are two. Pick the space by its job, not by eye.

| Space | Class | For |
| --- | --- | --- |
| 2px | `0.5` | A name and the line under it |
| 4px | `1` | Inside a menu, a badge, or a group of small buttons |
| 6px | `1.5` | An icon and its label |
| 8px | `2` | Items in a row or a group, and the sides of a small control |
| 10px | `2.5` | Above and below the text of a list row |
| 12px | `3` | Inside a dense box: a table cell, an alert, a popover |
| 16px | `4` | Inside a card, and the side of a page |
| 24px | `6` | Between sections |
| 32, 48, 64px | `8`, `12`, `16` | Between parts of a page |

The space inside a box is never smaller than the space between its items. When two jobs fit, use the larger space between groups and the smaller one inside them.

The full scale is 0, 1, 2, 4, 6, 8, 10, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 56, 64, 80, and 96px. Use the values that are not in the table only for a size that the layout needs. A space above 96px is layout and has no step.

To line up with another part, write the sum in `calc()`, so the next reader sees where the number comes from:

```css
padding-inline-start: calc(1rem + 0.375rem); /* the icon and its gap */
margin-block-start: calc((1.25rem - 0.875rem) / 2); /* a 14px icon on a 20px line */
```

## Focus

`--vh-focus` is sky 600 on light and sky 400 on dark, 3:1 on both pages. The theme uses it; components never do. Blue means focus and nothing else: links, selected items, selected text (`--vh-selection`), and primary buttons stay black and white.

```
A button, a link, a checkbox, a card link             → 2px ring, 2px outside
A menu item, an option, a tab, a table row            → 2px ring, inside the item
A link row in a framed list                           → add data-focus-inset, ring inside
A framed text field                                   → its frame turns blue and 2px (red with an error)
A field framed by a wrapper (prompt input)            → add data-focus-frame to the wrapper, it turns blue
A plain field with its own CSS border (DeviceFrame)   → add data-focus-frame to the field, it turns blue
A control whose face is a wrapper (a hidden select)   → add data-focus-ring to the wrapper, 2px ring outside
A field without a frame, the document editor          → the caret only
An element that code focused (tabindex="-1")          → no ring
```

A list that scrolls, such as a sidebar or an outline, clips a ring that sits outside. Give its rows `data-focus-inset`, or give the scroll container 4px of inline padding, so the whole ring shows.

## Media

`--vh-on-media` (white) and `--vh-media-scrim` (black at 50%) for marks over an image or a video, such as a focal point. They do not switch with the color mode, because the image does not.

## Type

Geist for text, Geist Mono for code, paths, package names, environment variables, and numbers that line up. Sizes: 12px meta, 13px dense tables, 14px UI and body, 16px reading prose and fields on touch screens. Never below 12px, except initials in an avatar or logo of 24px or less. No other sizes under 16px, and the design test finds them. Counters, keyboard keys, and badges are 12px too: make the box fit the text. Headings are `font-semibold` with `tracking-[-0.015em]` at 24px and up. Numbers that change use `tabular-nums`.

## Motion

[Motion](motion.md) has the rules and the effect for each component. In short: springs move things, the pressed thing gives, labels change letter by letter, and menus, popovers, and dialogs still open at once.
