<script lang="ts">
  import { CommandItem as Part } from "@ui-sdk/svelte/command";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CommandItemProps } from "../types.ts";

  let { value, disabled = false, shortcut, ...rest }: SvelteProps<CommandItemProps> & Omit<ComponentProps<typeof Part>, keyof CommandItemProps> = $props();
</script>

<Part {...rest} data-slot="command-item" {value} disabled={disabled || undefined} {shortcut} />
