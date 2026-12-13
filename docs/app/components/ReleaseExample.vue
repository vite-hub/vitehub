<script setup lang="ts">
import { useHighlightedCode } from "@vite-hub/ui";

const props = defineProps<{ code: string; language: "ts" | "sh" }>();
const lines = useHighlightedCode(() => props.code, () => props.language);
</script>

<template>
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
</template>
