<script lang="ts">
  import { DialogTitle as Part } from "@ui-sdk/svelte/dialog";
  import type { ComponentProps } from "svelte";

  let props: ComponentProps<typeof Part> = $props();
</script>

<Part {...props} data-slot="dialog-title" />
