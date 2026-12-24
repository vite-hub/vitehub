<script lang="ts">
  import type { ComponentProps } from "svelte";
  import { CopyButton } from "../../copy-button/svelte/index.ts";

  let { variant = "ghost", size = "xs", ...rest }: ComponentProps<typeof CopyButton> = $props();
</script>

<CopyButton {...rest} {variant} {size} />
