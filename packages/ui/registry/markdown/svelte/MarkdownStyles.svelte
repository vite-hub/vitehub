<script lang="ts">
  import { criticCss, typesetCss } from "comark-ui";
  import { shareTypeset } from "comark-ui/framework";
  import { onMount } from "svelte";

  let handle: HTMLStyleElement;
  onMount(() => {
    const style = handle.previousElementSibling;
    if (style instanceof HTMLStyleElement) return shareTypeset(style);
  });
</script>

{@html `<style data-comark-typeset="">${typesetCss + criticCss}</style>`}
<svelte:element this={"style"} bind:this={handle} />
