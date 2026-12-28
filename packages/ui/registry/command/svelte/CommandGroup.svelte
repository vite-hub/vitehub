<script lang="ts">
  import { CommandGroupLabel, CommandGroup as Part } from "@ui-sdk/svelte/command";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CommandGroupProps, CommandGroupSlots } from "../types.ts";

  let { heading, children, ...rest }: SvelteProps<CommandGroupProps, NoEmits, CommandGroupSlots> & Omit<ComponentProps<typeof Part>, "children"> = $props();
</script>

<Part {...rest} data-slot="command-group">
  {#if heading}<CommandGroupLabel data-slot="command-group-label">{heading}</CommandGroupLabel>{/if}
  {@render children?.()}
</Part>
