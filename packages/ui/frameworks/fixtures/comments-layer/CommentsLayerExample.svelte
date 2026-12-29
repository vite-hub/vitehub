<script lang="ts">
  import { onMount } from "svelte";
  import { CommentLayer, CommentSelectionBar, useComments } from "../../.generated/svelte/components/vitehub/comments/index.ts";
  import { observePage, options } from "./model.ts";

  const comments = useComments(options());
  let selected = $state(false);
  let quote = $state("");
  onMount(() => observePage(comments.client, active => selected = active, text => quote = text));
</script>

<div data-slot="example-comments-layer" style="height: 180vh">
  <p id="passage" style="margin: 0 auto; width: 60%; padding: 160px 0">Check this price.</p>
  <output>{quote}</output>
  {#if selected}<CommentSelectionBar onComment={() => comments.enter()} />{/if}
  <CommentLayer {comments} />
</div>
