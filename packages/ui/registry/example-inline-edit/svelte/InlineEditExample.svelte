<script lang="ts">
  import "../inline-edit-example.css";
  import { InlineEdit } from "../../inline-edit/svelte/index.ts";

  let title = $state("Launch plan");
  let summary = $state("Click any text to edit it. Enter saves, Escape puts the old text back.");

  async function save(value: string) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    if (value.toLowerCase().includes("fail")) throw new Error("The server refused this title");
  }
</script>

<div data-slot="example-inline-edit" class="example-inline-edit">
  <InlineEdit bind:value={title} {save} required label="Title" class="example-inline-edit-title" validate={(value) => value.length > 60 && "Keep the title under 60 characters"} />
  <InlineEdit bind:value={summary} multiline autosave label="Summary" placeholder="Add a summary" class="example-inline-edit-summary" />
  <InlineEdit bind:value={() => "Owned by the parent", () => {}} label="Owner" />
</div>
