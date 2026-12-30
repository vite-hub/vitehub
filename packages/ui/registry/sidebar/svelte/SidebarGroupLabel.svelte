<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { SidebarGroupLabelProps, SidebarGroupLabelSlots } from "../types.ts";

  let { label, children, ...rest }: SvelteProps<SidebarGroupLabelProps, NoEmits, SidebarGroupLabelSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="sidebar-group-label">{#if children}{@render children()}{:else}{label}{/if}</div>
