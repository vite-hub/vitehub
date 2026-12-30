<script lang="ts">
  import { DocumentHeader, DocumentHeaderRow } from "../../document-header/svelte/index.ts";
</script>

<div data-slot="example-document-header">
  <DocumentHeader title="Release notes">
    <DocumentHeaderRow label="Author">Ada Lovelace</DocumentHeaderRow>
    {#snippet more()}<DocumentHeaderRow label="Slug">release-notes</DocumentHeaderRow>{/snippet}
  </DocumentHeader>
</div>
