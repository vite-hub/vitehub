<script lang="ts">
  import { Switch } from "../../switch/svelte/index.ts";

  let previews = $state(true);
</script>

<div data-slot="example-switch" style="display: flex; flex-direction: column; gap: 0.75rem">
  <Switch bind:checked={previews} label="Preview deployments" />
  <Switch size="sm" label="Email me on failure" />
  <Switch defaultChecked label="Locked" disabled />
  <Switch aria-label="Maintenance mode" />
</div>
