<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { EmptyDescriptionSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, EmptyDescriptionSlots> & Omit<HTMLAttributes<HTMLParagraphElement>, "children"> = $props();
</script>

<p {...rest} data-slot="empty-description">{@render children?.()}</p>
