<script lang="ts">
  import type { BrowserFrameViewport } from "../../.generated/svelte/components/vitehub/browser-frame/index.ts";
  import { EditorPreview } from "../../.generated/svelte/components/vitehub/editor-preview/index.ts";
  import { MarkdownEditor } from "../../.generated/svelte/components/vitehub/markdown-editor/index.ts";
  import Link from "./Link.svelte";

  const blocks = (value: string) => value.split(/\n{2,}/).map(block => block.trim()).filter(Boolean).map((block) => {
    const level = block.match(/^#+/)?.[0].length ?? 0;
    return { tag: level ? `h${level}` : "p", text: block.replace(/^#+\s*/, "") };
  });
  const page = (value: string) => `<body>${blocks(value).map((block, index) => `<p data-source-path="${index}" tabindex="0">${block.text}</p>`).join("")}</body>`;

  let markdown = $state("# Title\n\nFirst.\n\n## Part\n\nSecond.\n\nThird.\n");
  let hovered = $state<string>();
  let active = $state<string>();
  let viewport = $state<BrowserFrameViewport>("desktop");
  let rulers = $state(false);
  let frameLast = $state("1");
  let custom = $state("Alpha\n\nBeta\n");
  let windowed = $state(false);
  let switched = $state<string>();
  let bound = $state<EditorPreview>();
  const shown = $derived(blocks(markdown));
</script>

<div data-slot="example-editor-preview-states" style="max-width: 64rem">
  <div data-slot="example-bound">
    <div style="display: grid; height: 24rem">
      <EditorPreview bind:this={bound} bind:value={markdown} bind:activePath={active} bind:hoveredPath={hovered} bind:rulers bind:viewport url="example.com/bound" windowUrl="notes.example.com/bound">
        {#snippet children()}
          <article>{#each shown as block, index (index)}<svelte:element this={block.tag} data-source-path={index} tabindex="0">{block.text}</svelte:element>{/each}</article>
        {/snippet}
        {#snippet status()}{shown.length} blocks{/snippet}
      </EditorPreview>
    </div>
    <output data-slot="example-bound-state">{JSON.stringify({ markdown, hovered: hovered ?? null, active: active ?? null, viewport, rulers })}</output>
    <button data-slot="example-reveal" type="button" onclick={() => bound?.revealInPreview("1")}>Reveal 1</button>
    <button data-slot="example-focus" type="button" onclick={() => bound?.focusInEditor("3")}>Focus 3</button>
  </div>
  <div data-slot="example-frame">
    <div style="display: grid; height: 24rem">
      <EditorPreview defaultValue={"One\n\nTwo\n\nThree\n"} defaultHoveredPath="1" defaultActivePath="2" defaultViewport="mobile" defaultRulers onHoveredPathChange={path => (frameLast = String(path))}>
        {#snippet children({ value })}
          <iframe srcdoc={page(value)} title="Page" style="border: 0; height: 12rem; width: 100%"></iframe>
        {/snippet}
      </EditorPreview>
    </div>
    <output data-slot="example-frame-last">{frameLast}</output>
  </div>
  <div data-slot="example-custom">
    <div style="display: grid; height: 24rem">
      <EditorPreview bind:value={custom}>
        {#snippet editor({ value, update, connect })}
          <MarkdownEditor {value} onValueChange={update}>
            {#snippet children({ editor: current })}<Link {connect} editor={current} />{/snippet}
          </MarkdownEditor>
        {/snippet}
        {#snippet preview({ value })}
          <div>{#each blocks(value) as block, index (index)}<p data-source-path={index}>{block.text}</p>{/each}</div>
        {/snippet}
      </EditorPreview>
    </div>
    <output data-slot="example-custom-value">{JSON.stringify(custom)}</output>
  </div>
  <div data-slot="example-switch">
    <div style="display: grid; height: 24rem">
      <EditorPreview defaultValue={"Left\n\nRight\n"} windowUrl={windowed ? "notes.example.com/switch" : undefined} onActivePathChange={path => (switched = path)}>
        {#snippet children({ value })}
          <div>{#each blocks(value) as block, index (index)}<p data-source-path={index}>{block.text}</p>{/each}</div>
        {/snippet}
      </EditorPreview>
    </div>
    <output data-slot="example-switch-active">{switched ?? ""}</output>
    <button data-slot="example-switch-window" type="button" onclick={() => (windowed = !windowed)}>Window</button>
  </div>
</div>
