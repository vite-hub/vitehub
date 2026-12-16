# ViteHub design system

ViteHub looks like the Vercel dashboard and shadcn/ui: Geist, black and white with neutral grays, hairline borders, 6px controls, and one blue that only marks focus. The Console, vitehub.dev, `@vite-hub/docs` sites such as comark-ui, and the playgrounds all use the same theme, so a component looks and behaves the same everywhere.

## Where it lives

- `packages/kit/src/styles/tokens.css` (`@vite-hub/kit/styles/tokens.css`): the tokens of every surface, under shadcn/ui names.
- `packages/kit/src/styles/default.css` and its scoped copy `default.scoped.css`: the ui-sdk style family that the parts of `@vite-hub/ui` and the Console use.
- `packages/ui/theme-focus-ring.css`: wrapper focus frames, including the row comment field. `@vite-hub/ui/styles.css` includes them.
- `packages/docs/runtime/theme/vitehub.css` and `packages/docs/src/vitehub-theme.ts`: the theme of `@vite-hub/docs` sites, which still render Nuxt UI. The CSS has the same token values as `tokens.css`, and `vitehubTheme` is their Nuxt UI app config. It sets the default variant, size, radius, and surface of each Nuxt UI component. `packages/kit/test/tokens.test.ts` fails when the two token files disagree.
- A surface adds styles only for parts that no other surface has, such as the docs shell. It never restyles a component that the theme already styles.

```css
@layer theme, base, ui-sdk, components, utilities;
@import "tailwindcss";
@import "@vite-hub/kit/styles/tokens.css";
@import "@vite-hub/kit/styles/tailwind.css";
@import "@vite-hub/kit/styles/default.css";
```

## Rules that apply everywhere

1. **Never style focus.** The theme draws one 2px blue ring (`--vh-focus`) on whatever has keyboard focus, and turns a text field's own frame blue (red when the field has an error). A writing surface without a frame, such as the command palette input or the document editor, shows focus with its caret. Rows in a clipped list get the ring inside; a link row opts in with `data-focus-inset`. Do not add `focus-visible:outline-*`, `focus-visible:ring-*`, `has-focus-visible:*`, or a `:focus` CSS rule. A component that needs a different focus shape is a theme change, not a component change. Why: every hand-made ring we had was a different color, offset, or width, and pages showed five focus styles at once.
2. **Never write a color.** Use the Nuxt UI tokens through their utilities (`text-muted`, `bg-elevated`, `border-default`) or `var(--ui-*)` and `var(--vh-*)` in CSS. No hex, `rgb()`, `oklch()`, or palette classes such as `text-zinc-500` or `bg-sky-600`. Brand logos are the only exception, and they live in one registry.
3. **Use the components for your surface.** The Console uses `@ui-sdk/vue` and `@vite-hub/kit`. Docs sites use Nuxt UI. Use the existing button, tab strip, badge, and empty state on each surface.
4. **Choose the button variant by its job.** Give row actions with a text label an outline so they are visible before hover. Keep toolbar and icon-only controls borderless. Follow the [component rules](design/components.md#button) and use the theme defaults for the rest.
5. **Keep weight still.** Selected and hover states change color, never font weight, so nothing moves.
6. **Use the platform's overlays.** In Vue, use the ui-sdk overlay (`@ui-sdk/vue/popover`, `menu`, `tooltip`, `dialog`). Surfaces that still render Nuxt UI, such as docs sites, keep its overlays (`UPopover`, `UDropdownMenu`, `UTooltip`, `UModal`). In plain-DOM code, such as the page pill or a script in a rendered document, use `popover` with `popovertarget`, `<dialog>` with `showModal()`, and CSS anchor positioning (`position-anchor`, `position-area`, `position-try-fallbacks`). Do not write your own Escape, outside-click, focus-trap, or placement code. Why: the browser closes, layers, and returns focus the same way on every page, and a hand-made overlay gets one of those wrong. The support rules and the known exceptions are in [AGENTS.md](../AGENTS.md#native-first).

`test/design-rules.test.ts` fails on a focus class, a focus CSS rule, a color literal, or a hand-made tab strip in any surface. Run it with `vp test run test/design-rules.test.ts`.

## Read when needed

- [Tokens](design/tokens.md): which background, text, border, radius, and shadow to use.
- [Components](design/components.md): which component and which variant for each job.
- [Motion](design/motion.md): how a control reacts to a press, a drag, and a change of state, and which effect each component gets.
- [Brand](design/brand.md): the logo, its assets, and the tone of UI copy.
