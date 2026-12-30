<script lang="ts">
  import { DocumentEditor } from "../../.generated/svelte/components/vitehub/document-editor/index.ts";
  import type { DocumentEditorMode } from "../../.generated/svelte/components/vitehub/document-editor/index.ts";
  import { DocumentHeaderRow } from "../../.generated/svelte/components/vitehub/document-header/index.ts";

  let markdown = $state("# Hello\n");
  let mode = $state<DocumentEditorMode>("rich");
  let expandedLog = $state<string[]>([]);
  let localLog = $state<string[]>([]);
  let refused = $state<string[]>([]);
</script>

<div data-slot="example-document-editor" style="max-width: 36rem">
  <div data-slot="example-bare">
    <DocumentEditor><div data-slot="example-own-editor">Own editor</div></DocumentEditor>
  </div>
  <div data-slot="example-full">
    <DocumentEditor bind:value={markdown} bind:mode title="Release notes" sourceToggle onExpandedChange={(expanded) => expandedLog.push(String(expanded))}>
      {#snippet eyebrow()}<span data-slot="example-eyebrow">Blog / Drafts</span>{/snippet}
      {#snippet actions()}<button type="button">Publish</button>{/snippet}
      {#snippet properties()}<DocumentHeaderRow label="Author">Ada Lovelace</DocumentHeaderRow>{/snippet}
      {#snippet more()}<DocumentHeaderRow label="Slug">release-notes</DocumentHeaderRow>{/snippet}
      <div data-slot="example-own-editor">{markdown}</div>
    </DocumentEditor>
    <output data-slot="example-value">{`Markdown: ${markdown.trim()}, mode: ${mode}`}</output>
    <output data-slot="example-expanded">{`Expanded: ${expandedLog.join(", ")}`}</output>
  </div>
  <div data-slot="example-local">
    <DocumentEditor
      defaultValue="Draft"
      defaultMode="source"
      sourceToggle
      modeLabel="View"
      richLabel="Page"
      sourceLabel="Text"
      onValueChange={(next) => localLog.push(`value ${next}`)}
      onModeChange={(next) => localLog.push(`mode ${next}`)}
    >
      <div data-slot="example-own-editor">Page view</div>
    </DocumentEditor>
    <output data-slot="example-local-log">{`Local: ${localLog.join(", ")}`}</output>
  </div>
  <div data-slot="example-refused">
    <DocumentEditor
      bind:value={() => "Fixed", () => {}}
      bind:mode={() => "source", () => {}}
      bind:expanded={() => false, () => {}}
      sourceToggle
      title="Refused"
      onValueChange={(next) => refused.push(`value ${next}`)}
      onModeChange={(next) => refused.push(`mode ${next}`)}
      onExpandedChange={(next) => refused.push(`expanded ${next}`)}
    >
      {#snippet more()}<DocumentHeaderRow label="Id">7</DocumentHeaderRow>{/snippet}
      <div data-slot="example-own-editor">Fixed page</div>
    </DocumentEditor>
    <output data-slot="example-refused-log">{`Asked: ${refused.join(", ")}`}</output>
  </div>
  <div data-slot="example-slots">
    <DocumentEditor defaultValue="Source text" defaultMode="source" sourceToggle>
      {#snippet toolbar({ mode: current })}<span data-slot="example-toolbar">{`Toolbar in ${current}`}</span>{/snippet}
      {#snippet source()}<pre data-slot="example-source">Whole file</pre>{/snippet}
      <div data-slot="example-own-editor">Page view</div>
    </DocumentEditor>
  </div>
  <div data-slot="example-body">
    <DocumentEditor defaultMode="source">
      {#snippet body({ mode: current })}<p data-slot="example-own-body">{`Own ${current} body`}</p>{/snippet}
    </DocumentEditor>
  </div>
</div>
