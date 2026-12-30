<script module lang="ts">
  import { markdownPresetOptions } from "@vite-hub/ui/markdown/string-core";
  import { plugins as presetOf } from "comark-ui/svelte/plugins";

  const preset = presetOf(markdownPresetOptions);
</script>

<script lang="ts">
  import { MarkdownDocument } from "@comark/svelte";
  import type { MarkdownDocument as ParsedDocument, MarkdownNodeTransform, MarkdownOptions, MarkdownPlugin } from "@vite-hub/ui/markdown/core";
  import { createMarkdownFeed, markdownParser } from "@vite-hub/ui/markdown/string-core";
  import type { Component } from "svelte";
  import MarkdownMath from "./MarkdownMath.svelte";

  let { value, components, plugins, options, streaming = false, transformNode, class: className = "", ...rest }: {
    value: string;
    components: Record<string, Component<any>>;
    plugins?: MarkdownPlugin[];
    options?: MarkdownOptions;
    streaming?: boolean;
    transformNode?: MarkdownNodeTransform | readonly MarkdownNodeTransform[];
    class?: string;
    [attribute: string]: unknown;
  } = $props();

  const parse = $derived(markdownParser(preset, options, plugins));
  const withMath = $derived({ math: MarkdownMath, ...components });

  let document = $state.raw<ParsedDocument>();
  let failure = $state.raw<unknown>();
  const parsed = $derived.by(() => {
    if (failure) throw failure;
    return document;
  });

  const feed = createMarkdownFeed((result) => {
    failure = undefined;
    document = result;
  }, (error) => {
    failure = error;
  });

  $effect(() => feed.connect());
  $effect(() => feed.feed(parse, value, streaming));
</script>

{#if parsed}
  <MarkdownDocument {...rest} value={parsed} components={withMath} {transformNode} {streaming} class={className} />
{:else}
  <div {...rest} class={className}>{value}</div>
{/if}
