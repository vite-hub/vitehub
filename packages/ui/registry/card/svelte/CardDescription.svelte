<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CardDescriptionSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, CardDescriptionSlots> & Omit<HTMLAttributes<HTMLParagraphElement>, "children"> = $props();
</script>

<p {...rest} data-slot="card-description">{@render children?.()}</p>
