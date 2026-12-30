<script lang="ts">
  import type { Editor } from "@tiptap/core";

  let { editor, connect }: { editor: Editor; connect: (editor: Editor) => void } = $props();

  $effect(() => connect(editor));
</script>
