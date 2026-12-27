"use client";

import { Markdown } from "../../markdown/react/index.ts";

const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAKAAAAB4CAIAAAD6wG44AAAB90lEQVR42u3by20CQRBF0ZcyW2czW+JCchpeWGKBEDbfrqo50g2gVYdPCaZzOn1rcDECwAIswAIswAIswIAFWIAFWIAFWIABC7AAC7AAC7AACzBgARZgARZgARZgwAK8oG070hoFvG3H28HrCvwnLeauwHfRYm4G/LAu4wbAT+oyLg38El3GRYFfqMsYMODmuowBA26uyxgwYMCAAQMGvGPgt+oy9g4GDBgwYMCAAQP2WzRdwID9HwwYMGDPZAH2VCVgz0W72UDX3SS0bhfK/WDAAizAAizAAqzmwIfD12/wBgKfdRkPBL7QZTwK+Kou4yHAN3SLMy8/WwbQljWucLaM0S1lXOdsmaRbxLjU2TJMdzlztYNlpO6SUdY8WEbSfn6UZQ+WwbqfGWXxF19m6757mvU/YLIH3TdNs8UHTHai+9ppNvoSyU5oXzjNXltCdqX75EzbrQjLgNfqPjbTpmtg9ql770ybroELgOvo/nOm7VaEZcDVaP8z1qZr4ALgyrpXx9pxB1wGXF/3Yqwdd8BlwF10z2PtuAMuA+6l22g5WA/Mpohx6AKm29g4dGcbh+5s46CdbRy6s41Dd7Zx6M42Dt3ZxkE72zh0ZxuH7mzj0AVMt7Fx0M42Dt3ZxqE72zh0ZxuH7mzjoJ1tHLqzjUN3tnHozu4HSpuJZ/Vz0hEAAAAASUVORK5CYII=";

const value = `## Deploy notes

The **chat** route streams with \`streamText\`, and the cost grows as $O(n)$ in the message count.

\`\`\`ts [server/api/chat.post.ts]
export default defineEventHandler(async (event) => {
  const { messages } = await readBody(event);
  return streamText({ model, messages }).toUIMessageStreamResponse();
});
\`\`\`

![Preview of the deploy](${image})

- Run \`vitehub deploy\` from the app folder.
- Check the Console for the new version.
`;

export function MarkdownExample() {
  return (
    <div data-slot="example-markdown" style={{ minWidth: 0, maxWidth: "36rem" }}>
      <Markdown value={value} />
    </div>
  );
}
