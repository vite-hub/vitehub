<script lang="ts">
  import { Input } from "../../input/svelte/index.ts";

  let name = $state("");
</script>

<div data-slot="example-input" style="display: flex; flex-direction: column; gap: 0.75rem; max-width: 24rem">
  <Input bind:value={name} aria-label="Project name" placeholder="my-app" />
  <Input size="sm" aria-label="Search" placeholder="Search" />
  <Input aria-label="Domain" defaultValue="app.example.com" invalid />
  <Input aria-label="Region" defaultValue="auto" disabled />
</div>
