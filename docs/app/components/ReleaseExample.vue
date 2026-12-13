<script setup lang="ts">
import { useHighlightedCode } from "@vite-hub/ui";

const props = defineProps<{ demo?: "etag" | null; result: string; code: string; language: "ts" | "sh" }>();
const lines = useHighlightedCode(() => props.code, () => props.language);
</script>

<template>
  <div class="mt-5 min-w-0 rounded-xl bg-muted p-3 sm:p-6">
    <ReleaseCacheExample v-if="demo === 'etag'" />
    <details :open="!demo" :class="{ 'mt-4': demo }">
      <summary class="w-fit cursor-pointer py-1 text-sm font-medium text-muted hover:text-highlighted">Code and expected result</summary>
      <CodeBlock>
        <CodeBlockHeader>
          <CodeBlockTitle>
            <UIcon :name="language === 'ts' ? 'i-lucide-file-code' : 'i-lucide-terminal'" />
            {{ language === 'ts' ? 'TypeScript' : 'Terminal' }}
          </CodeBlockTitle>
          <CodeBlockActions>
            <CodeBlockCopyButton :value="code" />
          </CodeBlockActions>
        </CodeBlockHeader>
        <CodeBlockContent wrap>
          <CodeBlockLine v-for="(line, index) in lines" :key="index">
            <component :is="line" />
          </CodeBlockLine>
        </CodeBlockContent>
      </CodeBlock>
      <p class="mt-3 text-pretty text-sm leading-6 text-muted">{{ result }}</p>
    </details>
  </div>
</template>
