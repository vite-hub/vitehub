<script lang="ts">
  import { FileTree } from "../../file-tree/svelte/index.ts";

  const paths = ["app/app.vue", "app/components/Greeting.vue", "server/api/chat.post.ts", "package.json", "README.md"];
  const options = { search: true };
  let selected = $state<string | undefined>("app/components/Greeting.vue");
</script>

<div data-slot="example-file-tree" style="display: flex; flex-direction: column; gap: 0.5rem; max-width: 20rem">
  <FileTree bind:selectedPath={selected} {paths} {options} />
  <p data-slot="example-file-tree-selection">{selected ?? "No file selected"}</p>
</div>
