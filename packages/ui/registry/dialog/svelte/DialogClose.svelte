<script lang="ts">
  import { DialogClose as Part } from "@ui-sdk/svelte/dialog";
  import type { ComponentProps } from "svelte";

  let props: ComponentProps<typeof Part> = $props();
</script>

<Part {...props} data-slot="dialog-close" />
