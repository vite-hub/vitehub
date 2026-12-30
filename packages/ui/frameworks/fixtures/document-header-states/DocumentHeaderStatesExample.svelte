<script lang="ts">
  import { DocumentHeader, DocumentHeaderRow } from "../../.generated/svelte/components/vitehub/document-header/index.ts";

  let changes = $state<string[]>([]);
  let refused = $state<string[]>([]);
</script>

{#snippet trailing()}<i data-slot="example-trailing">*</i>{/snippet}

<div data-slot="example-document-header" style="max-width: 36rem">
  <div data-slot="example-bare"><DocumentHeader /></div>
  <div data-slot="example-title"><DocumentHeader title="Only a title" class="example-class" /></div>
  <div data-slot="example-heading">
    <DocumentHeader>
      {#snippet title()}<h2 data-slot="example-heading-text">Custom heading</h2>{/snippet}
    </DocumentHeader>
  </div>
  <div data-slot="example-actions">
    <DocumentHeader title="With actions">
      {#snippet actions()}<button type="button">Share</button>{/snippet}
    </DocumentHeader>
  </div>
  <div data-slot="example-primary">
    <DocumentHeader title="Primary only"><DocumentHeaderRow label="Author">Ada Lovelace</DocumentHeaderRow></DocumentHeader>
  </div>
  <div data-slot="example-more">
    <DocumentHeader title="More only">
      {#snippet more()}<DocumentHeaderRow label="Slug">welcome</DocumentHeaderRow>{/snippet}
    </DocumentHeader>
  </div>
  <div data-slot="example-full">
    <DocumentHeader title="Welcome to the blog" onExpandedChange={(expanded) => changes.push(String(expanded))}>
      {#snippet eyebrow()}<span data-slot="example-eyebrow">Blog / Drafts</span>{/snippet}
      {#snippet actions()}<button type="button">Share</button>{/snippet}
      <DocumentHeaderRow label="Author" control="author" description="Who wrote it" label-trailing={trailing}>
        {#snippet icon()}<b data-slot="example-row-icon">@</b>{/snippet}
        <input id="author" value="Ada Lovelace" />
      </DocumentHeaderRow>
      <DocumentHeaderRow label="Date" wide>12 March 2026</DocumentHeaderRow>
      {#snippet more()}
        <DocumentHeaderRow label="Slug" error="Slug is taken" control="slug"><input id="slug" value="welcome" /></DocumentHeaderRow>
        <DocumentHeaderRow label="Summary" missing>Not set</DocumentHeaderRow>
      {/snippet}
    </DocumentHeader>
    <output data-slot="example-changes">{`Changes: ${changes.join(", ")}`}</output>
  </div>
  <div data-slot="example-labels">
    <DocumentHeader title="Custom words" moreLabel="Show details" lessLabel="Hide details" defaultExpanded>
      {#snippet more()}<DocumentHeaderRow label="Id">42</DocumentHeaderRow>{/snippet}
    </DocumentHeader>
  </div>
  <div data-slot="example-controlled">
    <DocumentHeader title="Controlled" bind:expanded={() => false, () => {}} onExpandedChange={(expanded) => refused.push(String(expanded))}>
      {#snippet more()}<DocumentHeaderRow label="Id">7</DocumentHeaderRow>{/snippet}
    </DocumentHeader>
    <output data-slot="example-refused">{`Asked: ${refused.join(", ")}`}</output>
  </div>
</div>
