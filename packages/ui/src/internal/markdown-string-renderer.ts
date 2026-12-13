/*
 * Parses Markdown strings without loading Vue block renderers. The caller supplies the lazy component map.
 */
import { Markdown as ComarkMarkdown, type MarkdownProps } from "@comark/vue";
import { vuePlugins } from "comark-ui/vue/plugins";
import alert from "@comark/vue/plugins/alert";
import attributes from "@comark/vue/plugins/attributes";
import components from "@comark/vue/plugins/components";
import frontmatter from "@comark/vue/plugins/frontmatter";
import linkify from "@comark/vue/plugins/linkify";
import taskList from "@comark/vue/plugins/task-list";
import { defineComponent, h, shallowRef, type PropType } from "vue";
import { markdownMath } from "./markdown-math.ts";
import { uiErrorDiagnostics } from "../error-diagnostics.ts";

type Katex = typeof import("katex").default;

const presetPlugins = vuePlugins({ chips: { download: false }, badge: { download: false }, icon: { fetch: false }, diagrams: { draw: false }, github: { html: false }, math: false });

let katexModule: Promise<Katex> | undefined;
let katexStyles: Promise<void> | undefined;

function loadKatexStyles(): Promise<void> {
  katexStyles ??= import("katex/dist/katex.min.css").then(() => undefined, (error: unknown) => {
    katexStyles = undefined;
    throw error;
  });
  return katexStyles;
}

function loadKatex(): Promise<Katex> {
  katexModule ??= Promise.all([import("katex"), loadKatexStyles()]).then(([module]) => module.default, (error: unknown) => {
    katexModule = undefined;
    throw error;
  });
  return katexModule;
}

function renderMath(katex: Katex, content: string, displayMode: boolean): string | undefined {
  try {
    return katex.renderToString(content, { displayMode, throwOnError: true, trust: false, maxExpand: 1000 });
  } catch {
    return undefined;
  }
}

const AgentMath = defineComponent({
  name: "AgentMath",
  props: { content: { default: "", type: String }, class: { default: "", type: String } },
  setup(props) {
    const katex = shallowRef<Katex>();
    void loadKatex().then(module => {
      katex.value = module;
    }).catch(() => undefined);
    return () => {
      const displayMode = props.class.includes("block");
      const html = katex.value ? renderMath(katex.value, props.content, displayMode) : undefined;
      return html === undefined
        ? h(displayMode ? "pre" : "code", { class: "vh-math-fallback" }, props.content)
        : h(displayMode ? "div" : "span", { class: props.class, innerHTML: html });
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
    return () => {
      const parserOptions = { ...props.options };
      const builtInPlugins = [
        frontmatter(),
        linkify(),
        alert(),
        taskList(),
        components(),
        attributes(),
        ...presetPlugins,
        markdownMath,
      ];
      const plugins = [...new Map(builtInPlugins.map(plugin => [plugin.name, plugin])).values()];
      for (const plugin of props.plugins ?? []) {
        if (plugin.name === "html") {
          throw uiErrorDiagnostics.UI_R0002({ message: "Markdown does not render raw HTML, so it does not take a plugin named `html`. Remove it from `plugins`." });
        }
        const index = plugins.findIndex(existing => existing.name === plugin.name);
        if (index >= 0) plugins[index] = plugin;
        else plugins.push(plugin);
      }
      const safePlugins = plugins.filter(plugin => plugin.name !== "html");
      const resolvedComponents: NonNullable<MarkdownProps["components"]> = { math: AgentMath, ...props.components };
      return h(ComarkMarkdown, {
        ...attrs,
        components: resolvedComponents,
        options: { ...parserOptions, registerDefaultPlugins: false },
        plugins: safePlugins,
        streaming: props.streaming,
        value: props.value,
      });
    };
  },
});
