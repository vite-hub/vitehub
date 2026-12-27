<script setup lang="ts">
import type { HighlighterCore, TokensResult } from "shiki/core";
import { useVirtualList } from "@vueuse/core";
import { computed, ref, shallowRef, watch } from "vue";
import { consoleHighlightLanguages } from "../client/highlight-languages";
import { languageForPath } from "./console-session-code-language";
import Icon from "./console-icon.vue";

let highlighter: Promise<HighlighterCore> | undefined;

function loadHighlighter(): Promise<HighlighterCore> {
  highlighter ??= Promise.all([
    import("shiki/core"),
    import("shiki/engine/javascript"),
    import("shiki/themes/github-light-default.mjs"),
    import("shiki/themes/github-dark-default.mjs"),
  ]).then(([{ createHighlighterCore }, { createJavaScriptRegexEngine }, light, dark]) =>
    createHighlighterCore({ engine: createJavaScriptRegexEngine(), langs: [], themes: [light.default, dark.default] }),
  );
  return highlighter;
}

const virtualizeThreshold = 80;
const lineHeightPx = 16;

const props = defineProps<{ content: string; path: string; wrap?: boolean }>();
const highlighted = shallowRef<Pick<TokensResult, "rootStyle" | "tokens"> | null>(null);
const loading = ref(false);
const highlightingFailed = ref(false);
let renderId = 0;

const language = computed(() => languageForPath(props.path));
const plainLines = computed(() => props.content.split("\n"));
const highlightedLines = computed(() => highlighted.value?.tokens ?? []);
const useVirtualHighlighted = computed(() => !props.wrap && highlightedLines.value.length > virtualizeThreshold);
const useVirtualPlain = computed(() => !props.wrap && plainLines.value.length > virtualizeThreshold);

const activeLines = computed(() =>
  highlighted.value && !highlightingFailed.value ? highlightedLines.value : plainLines.value,
);
const {
  list: virtualLines,
  containerProps,
  wrapperProps,
} = useVirtualList(activeLines, { itemHeight: lineHeightPx, overscan: 30 });
const renderedVirtualLines = computed(() =>
  virtualLines.value.length > 0
    ? virtualLines.value
    : activeLines.value.slice(0, 60).map((data, index) => ({ data, index })),
);

watch(
  () => [props.content, props.path] as const,
  async ([content]) => {
    const id = ++renderId;
    loading.value = true;
    highlighted.value = null;
    highlightingFailed.value = false;
    try {
      const languageName = language.value;
      const loadLanguage = consoleHighlightLanguages[languageName];
      if (!loadLanguage) {
        if (id === renderId) highlightingFailed.value = true;
        return;
      }
      const instance = await loadHighlighter();
      if (!instance.getLoadedLanguages().includes(languageName)) await instance.loadLanguage((await loadLanguage()).default);
      const rendered = instance.codeToTokens(content, {
        defaultColor: false,
        lang: languageName,
        themes: { dark: "github-dark-default", light: "github-light-default" },
      });
      if (id === renderId) highlighted.value = { rootStyle: rendered.rootStyle, tokens: rendered.tokens };
    } catch (error) {
      console.error("[vitehub] Workspace syntax highlighting failed.", error);
      if (id === renderId) highlightingFailed.value = true;
    } finally {
      if (id === renderId) loading.value = false;
    }
  },
  { immediate: true },
);

</script>

<template>
  <div v-bind="containerProps" class="session-code-preview" :data-wrap="wrap">
    <div v-if="loading && !highlighted" class="session-inspector__state">
      <Icon name="i-lucide-loader-circle" class="animate-spin" />Highlighting file…
    </div>
    <pre v-else-if="highlightingFailed || !highlighted" class="session-code-preview__plain"><code v-if="!useVirtualPlain"><span
      v-for="(line, index) in plainLines"
      :key="index"
      class="line"
    ><span>{{ line || "\u200b" }}</span></span></code><code v-else v-bind="wrapperProps"><span
      v-for="{ data: line, index } in renderedVirtualLines"
      :key="index"
      class="line"
      :data-line="index + 1"
    ><span>{{ line || "\u200b" }}</span></span></code></pre>
    <div v-else class="session-code-preview__html">
      <!-- doctor-disable-next-line design-system/no-dynamic-inline-styles -- Shiki supplies the light and dark theme variables for this preview. -->
      <pre class="shiki" :style="highlighted.rootStyle" tabindex="0"><code v-if="!useVirtualHighlighted"><template
        v-for="(line, lineIndex) in highlighted.tokens" :key="lineIndex"
      >{{ lineIndex > 0 ? "\n" : "" }}<span class="line"><!-- doctor-disable-next-line design-system/no-dynamic-inline-styles -- Shiki selects each token's syntax style at runtime.
      --><span v-for="(token, tokenIndex) in line" :key="tokenIndex" :style="token.htmlStyle">{{ token.content }}</span></span></template></code><code v-else v-bind="wrapperProps"><span
        v-for="{ data: line, index } in renderedVirtualLines"
        :key="index"
        class="line"
        :data-line="index + 1"
      ><!-- doctor-disable-next-line design-system/no-dynamic-inline-styles -- Shiki selects each token's syntax style at runtime.
      --><span v-for="(token, tokenIndex) in (Array.isArray(line) ? line : [])" :key="tokenIndex" :style="token.htmlStyle">{{ token.content }}</span></span></code></pre>
    </div>
  </div>
</template>
