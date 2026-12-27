<script lang="ts">
  import Rocket from "@lucide/svelte/icons/rocket";
  import { Icon } from "../../icon/svelte/index.ts";
</script>

<div data-slot="example-icon" style="display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem">
  <Icon size="xs"><Rocket /></Icon>
  <Icon size="sm"><Rocket /></Icon>
  <Icon><Rocket /></Icon>
  <Icon size="lg" label="Deployed"><Rocket /></Icon>
</div>
