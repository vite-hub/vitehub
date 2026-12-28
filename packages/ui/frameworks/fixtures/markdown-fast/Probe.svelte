<script lang="ts">
  import { onMount } from "svelte";
  import { count } from "./counts.ts";

  onMount(() => count("mounts"));
</script>

<i data-slot="probe">probe</i>
