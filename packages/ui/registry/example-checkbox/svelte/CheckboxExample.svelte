<script lang="ts">
  import { Checkbox } from "../../checkbox/svelte/index.ts";
  import type { CheckboxValue } from "../../checkbox/svelte/index.ts";

  let terms = $state<CheckboxValue>(false);
</script>

<div data-slot="example-checkbox" style="display: flex; flex-direction: column; gap: 0.75rem">
  <Checkbox bind:checked={terms} label="I accept the terms" />
  <Checkbox defaultChecked label="Run migrations" description="Before the new version takes traffic." />
  <Checkbox defaultChecked="indeterminate" label="All regions" />
  <Checkbox label="Archived" disabled />
</div>
