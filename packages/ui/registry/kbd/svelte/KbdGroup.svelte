<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { KbdGroupSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, KbdGroupSlots> & Omit<HTMLAttributes<HTMLElement>, "children"> = $props();
</script>

<kbd {...rest} data-slot="kbd-group">{@render children?.()}</kbd>
