<script setup lang="ts">
import { Button, Icon, useHighlightedCode } from "@vite-hub/ui";

const code = `<script setup lang="ts">
import { Chat } from "@ai-sdk/vue";
import { ref } from "vue";

const input = ref("");
const chat = new Chat({});

function send() {
  chat.sendMessage({ text: input.value });
  input.value = "";
}
<\/script>

<template>
  <div class="flex flex-col gap-4">
    <div v-for="message in chat.messages" :key="message.id">
      <template v-for="(part, index) in message.parts" :key="index">
        <p v-if="part.type === 'text'">{{ part.text }}</p>
      </template>
    </div>
    <form @submit.prevent="send">
      <input data-slot="input" aria-label="Message" v-model="input" />
      <Button variant="solid" type="submit" :disabled="chat.status !== 'ready'">Send</Button>
    </form>
  </div>
</template>`;

const expanded = ref(false);
const lines = useHighlightedCode(code, "vue");
const id = useId();
</script>

<template>
  <div class="flex w-full max-w-md flex-col gap-4">
    <CodeBlock>
      <CodeBlockHeader>
        <CodeBlockTitle>app/components/ChatPanel.vue</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton :value="code" />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent :id="id" line-numbers :class="expanded ? undefined : 'max-h-64 overflow-y-hidden'">
        <CodeBlockLine v-for="(line, index) in lines" :key="index">
          <component :is="line" />
        </CodeBlockLine>
      </CodeBlockContent>
      <CodeBlockFooter class="justify-center">
        <Button
          variant="ghost"
          size="xs"
          :aria-expanded="expanded"
          :aria-controls="id"
          @click="expanded = !expanded"
        >
          <template #icon><Icon :name="expanded ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" /></template>
          {{ expanded ? "Show less" : "Show more" }}
        </Button>
      </CodeBlockFooter>
    </CodeBlock>
  </div>
</template>
