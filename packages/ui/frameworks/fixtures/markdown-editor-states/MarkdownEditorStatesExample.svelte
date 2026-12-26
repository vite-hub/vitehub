<script lang="ts">
  import { Editor } from "@tiptap/core";
  import StarterKit from "@tiptap/starter-kit";
  import { onMount } from "svelte";
  import { MarkdownEditor } from "../../.generated/svelte/components/vitehub/markdown-editor/index.ts";

  const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const failing = async () => {
    throw new Error("Upload refused");
  };
  const succeeding = async () => pixel;

  let own = $state("# Hello\n\nWorld\n");
  let moved = $state("First\n\nSecond\n");
  let refused = $state<string[]>([]);
  let local = $state<string[]>([]);
  let given = $state.raw<Editor>();
  let givenShown = $state(true);
  let givenLog = $state<string[]>([]);
  let uploaded = $state("");
  let uploadLog = $state<string[]>([]);
  let working = $state(false);

  onMount(() => {
    const created = new Editor({ extensions: [StarterKit], content: "<p>Given</p>" });
    (window as unknown as { givenEditor?: Editor }).givenEditor = created;
    given = created;
    return () => created.destroy();
  });
</script>

<div data-slot="example-markdown-editor-states" style="max-width: 36rem">
  <div data-slot="example-own">
    <MarkdownEditor bind:value={own} />
    <button type="button" data-slot="example-set" onclick={() => { own = "# From parent\n"; }}>Set from parent</button>
    <output data-slot="example-own-value">{JSON.stringify(own)}</output>
  </div>
  <div data-slot="example-refused">
    <MarkdownEditor bind:value={() => "Fixed\n", () => {}} onValueChange={next => refused.push(next)} />
    <output data-slot="example-refused-log">{JSON.stringify(refused)}</output>
  </div>
  <div data-slot="example-defaults">
    <MarkdownEditor defaultValue="Draft" onValueChange={next => local.push(next)} />
    <output data-slot="example-defaults-log">{JSON.stringify(local)}</output>
  </div>
  <div data-slot="example-drag">
    <MarkdownEditor bind:value={moved} />
    <output data-slot="example-drag-value">{JSON.stringify(moved)}</output>
  </div>
  <div data-slot="example-given">
    {#if given && givenShown}<MarkdownEditor editor={given} onValueChange={next => givenLog.push(next)} />{/if}
    <button type="button" data-slot="example-hide" onclick={() => { givenShown = false; }}>Hide</button>
    <output data-slot="example-given-log">{JSON.stringify(givenLog)}</output>
  </div>
  <div data-slot="example-upload">
    <MarkdownEditor bind:value={uploaded} upload={working ? succeeding : failing} onError={event => uploadLog.push((event.error as Error).message)} />
    <button type="button" data-slot="example-working" onclick={() => { working = true; }}>Use a working upload</button>
    <output data-slot="example-upload-value">{JSON.stringify(uploaded)}</output>
    <output data-slot="example-upload-log">{JSON.stringify(uploadLog)}</output>
  </div>
</div>
