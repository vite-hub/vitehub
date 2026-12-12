import { MarkdownDocument as ComarkDocument, type MarkdownProps, type MarkdownDocumentProps } from "@comark/vue";
import { criticCss, typesetCss } from "comark-ui";
import { components as lazyComarkComponents } from "comark-ui/vue/lazy";
import { pascalCase } from "comark/utils";
import { defineAsyncComponent, defineComponent, h, type PropType } from "vue";
import { uiErrorDiagnostics } from "../error-diagnostics.ts";
import { useViteHubUIMotionEnabled } from "../config.ts";

export type MarkdownValue = string | NonNullable<MarkdownDocumentProps["value"]>;
export type MarkdownComponents = NonNullable<MarkdownProps["components"]>;
export type MarkdownPlugins = NonNullable<MarkdownProps["plugins"]>;
export type MarkdownOptions = NonNullable<MarkdownProps["options"]>;

const DocumentStyles = defineComponent({
  setup: () => () => h("style", { "data-comark-typeset": "", innerHTML: typesetCss + criticCss }),
});

const MarkdownStringRenderer = defineAsyncComponent(() => import("./markdown-string-renderer.ts").then(module => module.MarkdownStringRenderer));

/**
 * The part of `Markdown` that renders pre-parsed Comark documents with on-demand block renderers, and lazy-loads
 * string parsing (Comark UI preset plugins and KaTeX) only when `value` is raw Markdown text.
 */
export const MarkdownRenderer = defineComponent({
  name: "MarkdownRenderer",
  inheritAttrs: false,
  props: {
    components: { type: Object as PropType<MarkdownProps["components"]> },
    options: { type: Object as PropType<MarkdownProps["options"]> },
    plugins: { type: Array as PropType<MarkdownProps["plugins"]> },
    streaming: { default: false, type: Boolean },
    value: { default: "", type: [String, Object] as PropType<MarkdownValue> },
  },
  setup(props, { attrs }) {
    const motionEnabled = useViteHubUIMotionEnabled();
    return () => {
      if (typeof props.value === "string") {
        for (const plugin of props.plugins ?? []) {
          if (plugin.name === "html") {
            throw uiErrorDiagnostics.UI_R0002({ message: "Markdown does not render raw HTML, so it does not take a plugin named `html`. Remove it from `plugins`." });
          }
        }
      }
      const resolvedComponents: NonNullable<MarkdownProps["components"]> = {
        ...lazyComarkComponents,
        "typeset-styles": DocumentStyles,
        ...props.components,
      };
      for (const [name, component] of Object.entries(props.components ?? {})) {
        const tag = pascalCase(name);
        delete resolvedComponents[`Prose${tag}`];
        resolvedComponents[tag] = component;
      }
      if (!motionEnabled) resolvedComponents.ProseMotionRuntime = () => null;
      const shared = { ...attrs, components: resolvedComponents, streaming: props.streaming };
      return typeof props.value === "string"
        ? h(MarkdownStringRenderer, { ...shared, options: props.options, plugins: props.plugins, value: props.value })
        : h(ComarkDocument, { ...shared, value: props.value });
    };
  },
});
