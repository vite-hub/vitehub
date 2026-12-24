<script>
  import { permissionRefusal } from "./svelte.svelte.ts"

  let { check, args = [], pending = false, children, allowed, denied } = $props()
  const refusal = permissionRefusal(() => pending ? undefined : { name: check, args })
</script>

{#if refusal.current === null}
  {@render (allowed ?? children)?.()}
{:else if refusal.current !== undefined}
  {@render denied?.(refusal.current)}
{/if}
