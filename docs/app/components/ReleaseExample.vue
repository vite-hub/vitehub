<script setup lang="ts">
import { Icon, useHighlightedCode } from "@vite-hub/ui";
import type { ReleaseRecord } from "#vitehub-releases";

const { example } = defineProps<{ example: NonNullable<ReleaseRecord["example"]> }>();
const lines = useHighlightedCode(() => example.code, () => example.language);
</script>

<template>
  <div class="mt-5 min-w-0 rounded-xl bg-muted p-3 sm:p-6">
    <ReleaseCacheExample v-if="example.demo === 'etag'" />
    <ReleaseRetryExample v-else-if="example.demo === 'retry'" />
    <details :open="!example.demo" :class="{ 'mt-4': example.demo }">
      <summary class="w-fit cursor-pointer py-1 text-sm font-medium text-muted hover:text-highlighted">Code and expected result</summary>
      <CodeBlock>
        <CodeBlockHeader>
          <CodeBlockTitle>
            <Icon :name="example.language === 'ts' ? 'i-lucide-file-code' : 'i-lucide-terminal'" />
            {{ example.language === 'ts' ? 'TypeScript' : 'Terminal' }}
          </CodeBlockTitle>
          <CodeBlockActions>
            <CodeBlockCopyButton :value="example.code" />
          </CodeBlockActions>
        </CodeBlockHeader>
        <CodeBlockContent wrap>
          <CodeBlockLine v-for="(line, index) in lines" :key="index">
            <component :is="line" />
          </CodeBlockLine>
        </CodeBlockContent>
      </CodeBlock>
      <p class="mt-3 text-pretty text-sm leading-6 text-muted">{{ example.result }}</p>
    </details>
  </div>
</template>
