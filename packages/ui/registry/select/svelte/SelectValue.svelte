<script lang="ts">
  import { SelectValue as SelectValuePart } from "@ui-sdk/svelte/select";
  import type { ComponentProps } from "svelte";

  let rest: ComponentProps<typeof SelectValuePart> = $props();
</script>

<SelectValuePart {...rest} />
