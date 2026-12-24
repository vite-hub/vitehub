<script lang="ts">
  import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockLine, CodeBlockTitle, highlightedCode } from "../../code-block/svelte/index.ts";
  import type { CodeBlockLineKind } from "../../code-block/svelte/index.ts";

  const code = `export default defineEventHandler(async (event) => {
  const { messages } = await readBody(event);
  return streamText({ model: "anthropic/claude-sonnet-4.5", messages }).toUIMessageStreamResponse();
});`;
  const highlighted = highlightedCode(() => code, () => "ts");

  const patch = ` <template>
-  <p>Hello, {{ name }}</p>
+  <p class="text-sm">Hello, {{ name }}!</p>
 </template>`;

  function kindOf(line: string): CodeBlockLineKind | undefined {
    if (line.startsWith("+")) return "added";
    if (line.startsWith("-")) return "removed";
    return undefined;
  }
</script>

<div data-slot="example-code-block" style="display: flex; flex-direction: column; gap: 1rem; min-width: 0; max-width: 36rem">
  <CodeBlock>
    <CodeBlockHeader>
      <CodeBlockTitle>server/api/chat.post.ts</CodeBlockTitle>
      <CodeBlockActions>
        <CodeBlockCopyButton value={code} />
      </CodeBlockActions>
    </CodeBlockHeader>
    <CodeBlockContent lineNumbers>
      {#each highlighted.lines as line, index (index)}
        <CodeBlockLine kind={index === 2 ? "highlighted" : undefined} tokens={line} />
      {/each}
    </CodeBlockContent>
  </CodeBlock>
  <CodeBlock size="sm">
    <CodeBlockHeader>
      <CodeBlockTitle>app/components/Greeting.vue</CodeBlockTitle>
    </CodeBlockHeader>
    <CodeBlockContent>
      {#each patch.split("\n") as line, index (index)}
        <CodeBlockLine kind={kindOf(line)}>{line.slice(1)}</CodeBlockLine>
      {/each}
    </CodeBlockContent>
  </CodeBlock>
</div>
