<script lang="ts">
  import { DocumentEditor } from "../../document-editor/svelte/index.ts";
  import { MarkdownEditor } from "../../markdown-editor/svelte/index.ts";

  let markdown = $state("# Release notes\n\nThe calendar now shows the last day of the month.\n");
</script>

<div data-slot="example-document-editor">
  <DocumentEditor bind:value={markdown} title="Calendar" sourceToggle>
    <MarkdownEditor bind:value={markdown} />
  </DocumentEditor>
</div>
