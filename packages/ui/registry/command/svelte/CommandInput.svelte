<script lang="ts">
  import Search from "@lucide/svelte/icons/search";
  import { CommandInput as Part } from "@ui-sdk/svelte/command";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CommandInputProps, CommandInputSlots } from "../types.ts";

  let { label = "Search commands", placeholder = "Type a command or search…", icon, ...rest }: SvelteProps<CommandInputProps, NoEmits, CommandInputSlots> & Omit<ComponentProps<typeof Part>, keyof CommandInputProps> = $props();
</script>

<div data-slot="command-input-wrapper">
  {#if icon}{@render icon()}{:else}<Search aria-hidden="true" />{/if}
  <Part {...rest} data-slot="command-input" aria-label={label} {placeholder} />
</div>
