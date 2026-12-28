<script lang="ts">
  import "../../core/vitehub.css";
  import "../message.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { MessageProps, MessageSlots } from "../types.ts";

  let { align = "start", children, ...rest }: SvelteProps<MessageProps, NoEmits, MessageSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="message" data-align={align}>{@render children?.()}</div>
