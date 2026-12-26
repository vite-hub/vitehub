<script lang="ts">
  import { EditorPreview } from "../../editor-preview/svelte/index.ts";

  let markdown = $state(`# A walk to the lake

The trail starts behind the old mill and follows the river.

## What to bring

Water, a map, and a jacket for the ridge.

## Getting there

Take the morning bus and get off at the last stop.
`);

  const blocks = $derived(
    markdown.split(/\n{2,}/).map(block => block.trim()).filter(Boolean).map((block) => {
      const level = block.match(/^#+/)?.[0].length ?? 0;
      return { tag: level ? `h${level}` : "p", text: block.replace(/^#+\s*/, "") };
    }),
  );
</script>

<div data-slot="example-editor-preview">
  <EditorPreview bind:value={markdown} url="example.com/blog/a-walk-to-the-lake" windowUrl="notes.example.com/a-walk-to-the-lake">
    {#snippet children()}
      <article>
        {#each blocks as block, index (index)}
          <svelte:element this={block.tag} data-source-path={index} tabindex="0">{block.text}</svelte:element>
        {/each}
      </article>
    {/snippet}
    {#snippet status()}
      {blocks.length} blocks
    {/snippet}
  </EditorPreview>
</div>
