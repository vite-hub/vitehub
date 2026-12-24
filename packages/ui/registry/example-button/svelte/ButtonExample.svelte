<script lang="ts">
  import Plus from "@lucide/svelte/icons/plus";
  import { Button } from "../../button/svelte/index.ts";
</script>

<div data-slot="example-button" style="display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem">
  <Button variant="solid" label="Deploy" />
  <Button label="Cancel" />
  <Button variant="soft" label="Preview" />
  <Button variant="ghost" label="Skip" />
  <Button variant="link" label="Learn more" />
  <Button variant="destructive" label="Delete" />
  <Button size="sm" label="Small">
    {#snippet icon()}<Plus aria-hidden="true" />{/snippet}
  </Button>
  <Button aria-label="Add project" size="sm"><Plus aria-hidden="true" /></Button>
  <Button variant="solid" label="Saving" loading />
</div>
