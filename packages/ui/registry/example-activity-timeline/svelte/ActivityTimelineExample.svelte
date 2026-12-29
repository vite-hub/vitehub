<script lang="ts">
  import { ActivityTimeline, mergeActivity } from "../../activity-timeline/svelte/index.ts";
  import { pull, ticket } from "../data.ts";
</script>

<div data-slot="example-activity-timeline">
  <ActivityTimeline events={mergeActivity([ticket, pull])} />
</div>
