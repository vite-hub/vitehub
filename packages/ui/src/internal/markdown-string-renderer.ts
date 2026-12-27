/*
 * Parses Markdown strings without loading Vue block renderers. The caller supplies the lazy component map.
 */
import { Markdown as ComarkMarkdown, type MarkdownProps } from "@comark/vue";
import { plugins } from "comark-ui/vue/plugins";
import { computed, defineComponent, h, shallowRef, type PropType } from "vue";
import { loadKatex, markdownPlugins, markdownPresetOptions, mathView, type Katex } from "./markdown-string-core.ts";

const presetPlugins = plugins(markdownPresetOptions);
const defaultOptions = { registerDefaultPlugins: false };

const AgentMath = defineComponent({
  name: "AgentMath",
  props: { content: { default: "", type: String }, class: { default: "", type: String } },
  setup(props) {
    const katex = shallowRef<Katex>();
    void loadKatex().then(module => {
      katex.value = module;
    }).catch(() => undefined);
    return () => {
      const { block, html } = mathView(katex.value, props.content, props.class);
      return html === undefined
        ? h(block ? "pre" : "code", { class: "vh-math-fallback" }, props.content)
        : h(block ? "div" : "span", { class: props.class, innerHTML: html });
    };
  },
});

export const MarkdownStringRenderer = defineComponent({
  name: "MarkdownStringRenderer",
  inheritAttrs: false,
  props: {
    components: { type: Object as PropType<MarkdownProps["components"]>, required: true },
    options: { type: Object as PropType<MarkdownProps["options"]> },
    plugins: { type: Array as PropType<MarkdownProps["plugins"]> },
    streaming: { default: false, type: Boolean },
    value: { default: "", type: String },
  },
  setup(props, { attrs }) {
    const resolvedComponents = computed<NonNullable<MarkdownProps["components"]>>(() => ({ math: AgentMath, ...props.components }));
    const resolvedOptions = computed(() => (props.options ? { ...props.options, registerDefaultPlugins: false } : defaultOptions));
    const resolvedPlugins = computed(() => markdownPlugins(presetPlugins, props.plugins));
    return () => h(ComarkMarkdown, {
      ...attrs,
      components: resolvedComponents.value,
      options: resolvedOptions.value,
      plugins: resolvedPlugins.value,
      streaming: props.streaming,
      value: props.value,
    });
  },
});
