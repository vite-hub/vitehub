<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { PromptInputToolbarSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, PromptInputToolbarSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="prompt-input-toolbar">{@render children?.()}</div>
