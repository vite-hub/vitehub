<script lang="ts">
  import "../../core/vitehub.css";
  import "../kbd.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { KbdProps, KbdSlots } from "../types.ts";

  let { size = "md", label, children, ...rest }: SvelteProps<KbdProps, NoEmits, KbdSlots> & Omit<HTMLAttributes<HTMLElement>, "children"> = $props();
</script>

<kbd {...rest} data-slot="kbd" data-size={size}>{#if children}{@render children()}{:else}{label}{/if}</kbd>
