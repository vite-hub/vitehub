<script lang="ts">
  import "../../core/vitehub.css";
  import "../status.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { StatusProps, StatusSlots } from "../types.ts";
  import StatusIndicator from "./StatusIndicator.svelte";
  import StatusLabel from "./StatusLabel.svelte";

  let { tone = "neutral", size = "sm", colored = false, pulse = false, label, children, ...rest }: SvelteProps<StatusProps, NoEmits, StatusSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children"> = $props();
</script>

<span {...rest} data-slot="status" data-tone={tone} data-size={size} data-colored={colored ? "" : undefined} data-pulse={pulse ? "" : undefined}>
  {#if children}
    {@render children()}
  {:else}
    <StatusIndicator />
    {#if label}<StatusLabel>{label}</StatusLabel>{/if}
  {/if}
</span>
