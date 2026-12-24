<script module lang="ts">
  import type { MarkdownNodeTransform, MarkdownOptions, MarkdownPlugin, MarkdownValue } from "@vite-hub/ui/markdown/core";
  import type { Component } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";

  export type MarkdownProps = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
    value?: MarkdownValue;
    components?: Record<string, Component<any>>;
    plugins?: MarkdownPlugin[];
    options?: MarkdownOptions;
    streaming?: boolean;
    transformNode?: MarkdownNodeTransform | readonly MarkdownNodeTransform[];
  };
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../markdown.css";
  import { MarkdownDocument } from "@comark/svelte";
  import { rejectHtmlPlugin, resolveMarkdownComponents } from "@vite-hub/ui/markdown/core";
  import { components as lazyComponents } from "comark-ui/svelte/lazy";
  import MarkdownCodeBlock from "./MarkdownCodeBlock.svelte";
  import MarkdownImage from "./MarkdownImage.svelte";
  import MarkdownStyles from "./MarkdownStyles.svelte";

  let { value = "", components, plugins, options, streaming = false, transformNode, class: className = "", ...rest }: MarkdownProps = $props();

  let StringRenderer = $state.raw<Component<any>>();
  $effect(() => {
    if (typeof value === "string" && !StringRenderer) void import("./MarkdownString.svelte").then(module => (StringRenderer ??= module.default));
  });

  const resolved = $derived(resolveMarkdownComponents<Component<any>>({ ...lazyComponents, "typeset-styles": MarkdownStyles }, { pre: MarkdownCodeBlock, img: MarkdownImage, ...components }));
  const withNode: MarkdownNodeTransform = ({ tag, props, node }) => (tag === "pre" ? { props: { ...props, __node: node } } : undefined);
  const transforms = $derived([...(resolved.Pre === MarkdownCodeBlock ? [withNode] : []), ...(Array.isArray(transformNode) ? transformNode : transformNode ? [transformNode] : [])]);
  const classes = $derived(className ? `${className} vh-typeset vh-typeset-chat` : "vh-typeset vh-typeset-chat");
  const live = $derived(streaming ? `${classes} comark-stream` : classes);

  const text = $derived.by(() => {
    if (typeof value !== "string") return false;
    rejectHtmlPlugin(plugins);
    return true;
  });
</script>

{#if !text}
  <MarkdownDocument {...rest} data-slot="markdown" class={live} value={value as Exclude<typeof value, string>} components={resolved} transformNode={transforms} {streaming} />
{:else if StringRenderer}
  <StringRenderer {...rest} data-slot="markdown" class={live} value={value as string} components={resolved} {plugins} {options} transformNode={transforms} {streaming} />
{:else}
  <div {...rest} data-slot="markdown" class={classes}>{typeof value === "string" ? value : ""}</div>
{/if}
