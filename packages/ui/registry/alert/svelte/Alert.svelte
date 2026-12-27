<script lang="ts">
  import "../../core/vitehub.css";
  import "../alert.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { AlertProps, AlertSlots } from "../types.ts";

  let { tone = "neutral", variant = "soft", icon, children, ...rest }: SvelteProps<AlertProps, NoEmits, AlertSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="alert" data-tone={tone} data-variant={variant} role={tone === "error" || tone === "warning" ? "alert" : "status"}>
  {@render icon?.()}
  {@render children?.()}
</div>
