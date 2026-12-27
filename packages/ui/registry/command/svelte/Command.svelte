<script lang="ts">
  import "../../core/vitehub.css";
  import "../command.css";
  import { Command as CommandRoot } from "@ui-sdk/svelte/command";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CommandEmits, CommandProps, CommandSlots } from "../types.ts";

  let { query = $bindable(), defaultQuery, onQueryChange, onAction, children, ...rest }: SvelteProps<CommandProps, CommandEmits, CommandSlots> & Omit<ComponentProps<typeof CommandRoot>, "query" | "defaultQuery" | "onQueryChange" | "onAction" | "children"> = $props();
</script>

<CommandRoot {...rest} data-slot="command" bind:query {defaultQuery} {onQueryChange} onAction={(value) => onAction?.({ value })}>{@render children?.()}</CommandRoot>
