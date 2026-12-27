<script lang="ts">
  import X from "@lucide/svelte/icons/x";
  import { DrawerBackdrop, DrawerClose, DrawerContent } from "@ui-sdk/svelte/drawer";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { SheetContentProps, SheetContentSlots } from "../types.ts";

  let { closeLabel = "Close", close, children, ...rest }: SvelteProps<SheetContentProps, NoEmits, SheetContentSlots> & Omit<ComponentProps<typeof DrawerContent>, "children" | "render"> = $props();
</script>

<DrawerBackdrop>
  {#snippet render({ props: part })}<div {...part} data-slot="sheet-overlay"></div>{/snippet}
</DrawerBackdrop>
<DrawerContent {...rest}>
  {#snippet render({ props: part, state, children: inner })}<div {...part} data-slot="sheet-content">{@render inner?.(state)}</div>{/snippet}
  {@render children?.()}
  {#if close}{@render close()}{:else}<DrawerClose aria-label={closeLabel}>{#snippet render({ props: part, state, children: inner })}<button {...part} data-slot="sheet-close">{@render inner?.(state)}</button>{/snippet}<X aria-hidden="true" /></DrawerClose>{/if}
</DrawerContent>
