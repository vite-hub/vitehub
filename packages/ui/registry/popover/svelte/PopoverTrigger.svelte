<script lang="ts">
  import { PopoverTrigger as Part } from "@ui-sdk/svelte/popover";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { PopoverTriggerProps } from "../types.ts";

  let { disabled = false, ...rest }: SvelteProps<PopoverTriggerProps> & ComponentProps<typeof Part> = $props();
</script>

<Part {...rest} disabled={disabled || undefined} />
