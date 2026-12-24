<script lang="ts">
  import { CommandEmpty as Part } from "@ui-sdk/svelte/command";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CommandEmptyProps, CommandEmptySlots } from "../types.ts";

  let { label = "No results found.", children, ...rest }: SvelteProps<CommandEmptyProps, NoEmits, CommandEmptySlots> & Omit<ComponentProps<typeof Part>, "children"> = $props();
</script>

<Part {...rest} data-slot="command-empty">{#if children}{@render children()}{:else}{label}{/if}</Part>
