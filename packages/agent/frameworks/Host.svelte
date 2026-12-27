<script lang="ts">
  let { setup }: { setup: () => (() => string) | void } = $props()
  const text = setup()
</script>

{#if text}<p>{text()}</p>{/if}
