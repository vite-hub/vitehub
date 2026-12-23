<script lang="ts">
  import { MarkdownDocument } from "@comark/svelte";
  import { markdownPlugins, markdownPresetOptions } from "@vite-hub/ui/markdown/core";
  import type { MarkdownDocument as ParsedDocument, MarkdownNodeTransform, MarkdownOptions, MarkdownPlugin } from "@vite-hub/ui/markdown/core";
  import { createSerializedMarkdownParser } from "comark";
  import { plugins as presetOf } from "comark-ui/svelte/plugins";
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

  const preset = presetOf(markdownPresetOptions);
  const parse = $derived(createSerializedMarkdownParser({ ...options, registerDefaultPlugins: false, plugins: markdownPlugins(preset, plugins) }));
  const withMath = $derived({ math: MarkdownMath, ...components });

  let document = $state.raw<ParsedDocument>();
  let failure = $state.raw<unknown>();
  const parsed = $derived.by(() => {
    if (failure) throw failure;
    return document;
  });

  $effect(() => {
    const run = parse;
    const text = value.trim();
    const live = streaming;
    let active = true;
    run(text, { streaming: live }).then(result => {
      if (!active) return;
      failure = undefined;
      document = result;
    }, error => {
      if (active) failure = error;
    });
    return () => {
      active = false;
    };
  });
</script>

{#if parsed}
  <MarkdownDocument {...rest} value={parsed} components={withMath} {transformNode} {streaming} class={className} />
{:else}
  <div {...rest} class={className}>{value}</div>
{/if}
