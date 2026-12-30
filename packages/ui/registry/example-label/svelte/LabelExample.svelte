<script lang="ts">
  import { Input } from "../../input/svelte/index.ts";
  import { Label } from "../../label/svelte/index.ts";
</script>

<div data-slot="example-label" style="display: flex; flex-direction: column; gap: 0.75rem; max-width: 24rem">
  <Label for="example-label-email" label="Email" />
  <Input id="example-label-email" type="email" placeholder="you@example.com" />
</div>
