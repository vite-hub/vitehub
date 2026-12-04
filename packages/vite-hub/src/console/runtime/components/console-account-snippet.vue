<script setup lang="ts">
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader } from "@vite-hub/ui";
import { computed, ref } from "vue";

import { useConsoleToast } from "../client/toast";

const snippets = {
  nuxt: { label: "Nuxt", file: "nuxt.config.ts", code: "export default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: {\n    console: true,\n  },\n})" },
  vite: { label: "Vite", file: "vite.config.ts", code: "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [vitehub({\n    console: true,\n  })],\n})" },
  nitro: { label: "Nitro", file: "vite.config.ts", code: "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\nimport { nitro } from 'nitro/vite'\n\nexport default defineConfig({\n  plugins: [vitehub({\n    console: true,\n  }), nitro()],\n})" },
} as const;
type Framework = keyof typeof snippets;

const toast = useConsoleToast();
const framework = ref<Framework>("nuxt");
const snippet = computed(() => snippets[framework.value]);
const tabs = Object.entries(snippets).map(([value, item]) => ({ label: item.label, value }));
</script>

<template>
  <div class="grid gap-2">
    <CodeBlock size="sm" class="vitehub-account-snippet">
      <CodeBlockHeader class="vitehub-account-snippet__header">
        <UTabs
          v-model="framework"
          :items="tabs"
          :content="false"
          variant="link"
          size="xs"
          aria-label="Framework"
          :ui="{ list: 'border-b-0 p-0', trigger: 'px-2 py-2.5' }"
        />
        <CodeBlockActions>
          <span class="font-mono text-xs text-muted">{{ snippet.file }}</span>
          <CodeBlockCopyButton
            :value="snippet.code"
            :aria-label="`Copy ${snippet.file}`"
            color="neutral"
            @error="toast.show({ title: 'The browser blocked the clipboard. Select the code and copy it.' })"
          />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent :key="framework" class="vitehub-account-snippet__code">{{ snippet.code }}</CodeBlockContent>
    </CodeBlock>
    <p class="vitehub-account-snippet__node text-xs text-muted">
      On Node.js, set <code class="font-mono">publicUrl</code> to the app origin (for example, <code class="font-mono">https://app.example.com</code>) and build again.
      Keep the base path in the App URL you link (for example, <code class="font-mono">https://app.example.com/portal</code>).
    </p>
  </div>
</template>

<style>
.vitehub-account-snippet__header[data-slot="code-block-header"] {
  border-bottom: 0;
  padding-block: 0;
  padding-inline-start: 0.25rem;
}

.vitehub-account-snippet__code[data-slot="code-block-content"] {
  padding-top: 0.625rem;
}
</style>
