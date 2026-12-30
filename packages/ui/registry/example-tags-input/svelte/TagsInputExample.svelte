<script lang="ts">
  import { TagsInput } from "../../tags-input/svelte/index.ts";

  let domains = $state(["app.example.com", "www.example.com"]);
</script>

<div data-slot="example-tags-input" style="display: flex; flex-direction: column; gap: 0.75rem; max-width: 24rem">
  <TagsInput bind:value={domains} placeholder="Add a domain" aria-label="Domains" addOnPaste />
  <TagsInput defaultValue={["DEBUG"]} size="sm" placeholder="Add a key" aria-label="Keys" />
</div>
