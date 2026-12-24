<script lang="ts">
  import { Button } from "../../button/svelte/index.ts";
  import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "../../popover/svelte/index.ts";

  let open = $state(false);
</script>

<div data-slot="example-popover" style="display: flex; gap: 0.75rem">
  <Popover bind:open>
    <PopoverTrigger>
      {#snippet render({ props, state, children })}<Button {...props} data-slot="button" variant="outline">{@render children?.(state)}</Button>{/snippet}
      Share
    </PopoverTrigger>
    <PopoverContent>
      <p style="margin: 0 0 0.5rem">Anyone with the link can view this deployment.</p>
      <PopoverClose>
        {#snippet render({ props, state, children })}<Button {...props} data-slot="button" size="sm">{@render children?.(state)}</Button>{/snippet}
        Done
      </PopoverClose>
    </PopoverContent>
  </Popover>
</div>
