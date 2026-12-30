import { useState } from "react";
import { Markdown } from "../../.generated/react/components/vitehub/markdown/index.ts";
import { chunks, whole } from "./chunks.ts";

export function MarkdownStreamExample() {
  const [count, setCount] = useState(0);
  const [elsewhere, setElsewhere] = useState(false);
  return (
    <div data-slot="example-stream">
      <button data-slot="example-next" type="button" disabled={count >= chunks.length} onClick={() => setCount(count + 1)}>Next chunk</button>
      <button data-slot="example-whole" type="button" onClick={() => setElsewhere(true)}>Whole text</button>
      <p data-slot="example-count">{`Chunk ${count} of ${chunks.length}`}</p>
      <div data-slot="example-streamed"><Markdown value={chunks.slice(0, count).join("")} streaming={count < chunks.length} /></div>
      {elsewhere ? <div data-slot="example-final"><Markdown value={whole} /></div> : null}
    </div>
  );
}
