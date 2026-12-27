"use client";

import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockLine, CodeBlockTitle, useHighlightedCode } from "../../code-block/react/index.ts";
import type { CodeBlockLineKind } from "../../code-block/react/index.ts";

const code = `export default defineEventHandler(async (event) => {
  const { messages } = await readBody(event);
  return streamText({ model: "anthropic/claude-sonnet-4.5", messages }).toUIMessageStreamResponse();
});`;

const patch = ` <template>
-  <p>Hello, {{ name }}</p>
+  <p class="text-sm">Hello, {{ name }}!</p>
 </template>`;

function kindOf(line: string): CodeBlockLineKind | undefined {
  if (line.startsWith("+")) return "added";
  if (line.startsWith("-")) return "removed";
  return undefined;
}

export function CodeBlockExample() {
  const lines = useHighlightedCode(code, "ts");
  return (
    <div data-slot="example-code-block" style={{ display: "flex", flexDirection: "column", gap: "1rem", minWidth: 0, maxWidth: "36rem" }}>
      <CodeBlock>
        <CodeBlockHeader>
          <CodeBlockTitle>server/api/chat.post.ts</CodeBlockTitle>
          <CodeBlockActions>
            <CodeBlockCopyButton value={code} />
          </CodeBlockActions>
        </CodeBlockHeader>
        <CodeBlockContent lineNumbers>
          {lines.map((line, index) => <CodeBlockLine key={index} kind={index === 2 ? "highlighted" : undefined}>{line}</CodeBlockLine>)}
        </CodeBlockContent>
      </CodeBlock>
      <CodeBlock size="sm">
        <CodeBlockHeader>
          <CodeBlockTitle>app/components/Greeting.vue</CodeBlockTitle>
        </CodeBlockHeader>
        <CodeBlockContent>
          {patch.split("\n").map((line, index) => <CodeBlockLine key={index} kind={kindOf(line)}>{line.slice(1)}</CodeBlockLine>)}
        </CodeBlockContent>
      </CodeBlock>
    </div>
  );
}
