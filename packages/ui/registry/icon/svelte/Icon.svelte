<script lang="ts">
  import "../../core/vitehub.css";
  import "../icon.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { IconProps, IconSlots } from "../types.ts";

  let { size = "md", label, children, ...rest }: SvelteProps<IconProps, NoEmits, IconSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children"> = $props();
</script>

<span {...rest} data-slot="icon" data-size={size} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : "true"}>{@render children?.()}</span>
