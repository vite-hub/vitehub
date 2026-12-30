<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { AlertTitleSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, AlertTitleSlots> & Omit<HTMLAttributes<HTMLParagraphElement>, "children"> = $props();
</script>

<p {...rest} data-slot="alert-title">{@render children?.()}</p>
