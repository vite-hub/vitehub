import { Bubble, BubbleContent, BubbleGroup, BubbleReactions } from "../../bubble/react/index.ts";

export function BubbleExample() {
  return (
    <div data-slot="example-bubble" style={{ display: "flex", flexDirection: "column", gap: "1.5rem", maxWidth: "28rem" }}>
      <BubbleGroup>
        <Bubble align="end">
          <BubbleContent>Ship it on Friday?</BubbleContent>
        </Bubble>
        <Bubble variant="soft">
          <BubbleContent>Friday works. I will tag the release.</BubbleContent>
          <BubbleReactions role="img" aria-label="Reaction: thumbs up">👍</BubbleReactions>
        </Bubble>
        <Bubble variant="soft" tone="info">
          <BubbleContent render={({ props }) => <button {...props} type="button">Open the release notes</button>} />
        </Bubble>
      </BubbleGroup>
      <Bubble variant="outline">
        <BubbleContent>An outline bubble for rich content.</BubbleContent>
      </Bubble>
      <Bubble variant="destructive">
        <BubbleContent>Failed: the deploy stopped.</BubbleContent>
      </Bubble>
    </div>
  );
}
