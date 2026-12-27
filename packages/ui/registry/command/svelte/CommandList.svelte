<script lang="ts">
  import { CommandList as Part } from "@ui-sdk/svelte/command";
  import type { ComponentProps } from "svelte";

  let props: ComponentProps<typeof Part> = $props();
</script>

<Part {...props} data-slot="command-list" />
