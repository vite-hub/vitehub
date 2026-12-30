<script lang="ts">
  import { TooltipTrigger as Part } from "@ui-sdk/svelte/tooltip";
  import type { ComponentProps } from "svelte";

  let props: ComponentProps<typeof Part> = $props();
</script>

<Part {...props} data-slot="tooltip-trigger" />
