<script lang="ts">
  import Settings from "@lucide/svelte/icons/settings";
  import { Tooltip, TooltipContent, TooltipTrigger } from "../../tooltip/svelte/index.ts";
</script>

<div data-slot="example-tooltip" style="display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem">
  <Tooltip label="Deploy the main branch">
    <TooltipTrigger>Deploy</TooltipTrigger>
  </Tooltip>
  <Tooltip delay={0}>
    <TooltipTrigger aria-label="Settings"><Settings aria-hidden="true" /></TooltipTrigger>
    <TooltipContent side="bottom">Settings</TooltipContent>
  </Tooltip>
</div>
