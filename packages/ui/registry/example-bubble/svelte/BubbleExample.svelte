<script lang="ts">
  import { Bubble, BubbleContent, BubbleGroup, BubbleReactions } from "../../bubble/svelte/index.ts";
</script>

<div data-slot="example-bubble" style="display: flex; flex-direction: column; gap: 1.5rem; max-width: 28rem">
  <BubbleGroup>
    <Bubble align="end">
      <BubbleContent>Ship it on Friday?</BubbleContent>
    </Bubble>
    <Bubble variant="soft">
      <BubbleContent>Friday works. I will tag the release.</BubbleContent>
      <BubbleReactions role="img" aria-label="Reaction: thumbs up">👍</BubbleReactions>
    </Bubble>
    <Bubble variant="soft" tone="info">
      <BubbleContent>
        {#snippet render({ props })}<button {...props} type="button">Open the release notes</button>{/snippet}
      </BubbleContent>
    </Bubble>
  </BubbleGroup>
  <Bubble variant="outline">
    <BubbleContent>An outline bubble for rich content.</BubbleContent>
  </Bubble>
  <Bubble variant="destructive">
    <BubbleContent>Failed: the deploy stopped.</BubbleContent>
  </Bubble>
</div>
