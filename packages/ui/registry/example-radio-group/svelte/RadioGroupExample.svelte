<script lang="ts">
  import { RadioGroup } from "../../radio-group/svelte/index.ts";

  let plan = $state<string | null>("team");
  const plans = [
    { label: "Hobby", value: "hobby", description: "For side projects" },
    { label: "Team", value: "team", description: "For a team that ships daily" },
    { label: "Enterprise", value: "enterprise", description: "Talk to us", disabled: true },
  ];
</script>

<div data-slot="example-radio-group" style="display: flex; flex-direction: column; gap: 1.25rem; max-width: 32rem">
  <RadioGroup bind:value={plan} items={plans} aria-label="Plan" />
  <RadioGroup items={["Daily", "Weekly", "Monthly"]} defaultValue="Weekly" orientation="horizontal" aria-label="Frequency" />
  <RadioGroup items={plans} defaultValue="hobby" variant="outline" aria-label="Plan cards" />
</div>
