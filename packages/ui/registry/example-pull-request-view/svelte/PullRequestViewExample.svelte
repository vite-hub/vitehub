<script lang="ts">
  import { PullRequestView } from "../../pull-request-view/svelte/index.ts";
  import { checks, full } from "../data.ts";

  let verdict = $state("");
</script>

<div data-slot="example-pull-request-view">
  <PullRequestView pull={full} checks={checks} canReview onSubmit={({ event }) => verdict = event} />
  <output data-slot="example-verdict">{verdict}</output>
</div>
