<script lang="ts">
  import "../footer.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { SidebarFooterProps, SidebarFooterSlots } from "../types.ts";

  let { stacked = false, actions, trailing, children, ...rest }: SvelteProps<SidebarFooterProps, NoEmits, SidebarFooterSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="sidebar-footer">
  {@render children?.()}
  {#if actions || trailing}
    <div data-slot="sidebar-footer-actions" data-stacked={stacked ? "" : undefined}>
      {@render actions?.()}
      {#if trailing}<div data-slot="sidebar-footer-trailing">{@render trailing()}</div>{/if}
    </div>
  {/if}
</div>
