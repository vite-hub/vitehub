import { MarkdownDocument as ComarkDocument, type MarkdownProps, type MarkdownDocumentProps } from "@comark/vue";
import { criticCss, typesetCss } from "comark-ui";
import { shareTypeset } from "comark-ui/framework";
import { components as lazyComarkComponents } from "comark-ui/vue/lazy";
import { computed, defineAsyncComponent, defineComponent, h, onMounted, onUnmounted, shallowRef, type PropType } from "vue";
import { useViteHubUIMotionEnabled } from "./config-base.ts";
import { rejectHtmlPlugin, resolveMarkdownComponents } from "./markdown-core.ts";

export type MarkdownValue = string | NonNullable<MarkdownDocumentProps["value"]>;
export type MarkdownComponents = NonNullable<MarkdownProps["components"]>;
export type MarkdownPlugins = NonNullable<MarkdownProps["plugins"]>;
export type MarkdownOptions = NonNullable<MarkdownProps["options"]>;

const css = typesetCss + criticCss;

const DocumentStyles = defineComponent({
  setup() {
    const style = shallowRef<HTMLStyleElement>();
    let release = () => {};
    onMounted(() => {
      if (!style.value!.firstChild) style.value!.textContent = css;
      release = shareTypeset(style.value!);
    });
    onUnmounted(() => release());
    return () => h("style", typeof document === "undefined" ? { "data-comark-typeset": "", "innerHTML": css } : { "data-comark-typeset": "", "ref": style });
  },
});

const baseComponents = { ...lazyComarkComponents, "typeset-styles": DocumentStyles };
const noopMotionRuntime = () => null;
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
    const resolvedComponents = computed<NonNullable<MarkdownProps["components"]>>(() => {
      const resolved = resolveMarkdownComponents(baseComponents, props.components);
      if (!motionEnabled) resolved.ProseMotionRuntime = noopMotionRuntime;
      return resolved;
    });
    return () => {
      if (typeof props.value === "string") rejectHtmlPlugin(props.plugins);
      const shared = { ...attrs, components: resolvedComponents.value, streaming: props.streaming };
      return typeof props.value === "string"
        ? h(MarkdownStringRenderer, { ...shared, options: props.options, plugins: props.plugins, value: props.value })
        : h(ComarkDocument, { ...shared, value: props.value });
    };
  },
});
