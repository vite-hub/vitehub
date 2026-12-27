"use client";

import { createElement, useMemo, useState } from "react";
import { EditorPreview } from "../../editor-preview/react/index.ts";

const initial = `# A walk to the lake

The trail starts behind the old mill and follows the river.

## What to bring

Water, a map, and a jacket for the ridge.

## Getting there

Take the morning bus and get off at the last stop.
`;

export function EditorPreviewExample() {
  const [markdown, setMarkdown] = useState(initial);
  const blocks = useMemo(() =>
    markdown.split(/\n{2,}/).map(block => block.trim()).filter(Boolean).map((block) => {
      const level = block.match(/^#+/)?.[0].length ?? 0;
      return { tag: level ? `h${level}` : "p", text: block.replace(/^#+\s*/, "") };
    }), [markdown]);
  return (
    <div data-slot="example-editor-preview">
      <EditorPreview value={markdown} onValueChange={setMarkdown} url="example.com/blog/a-walk-to-the-lake" windowUrl="notes.example.com/a-walk-to-the-lake" status={`${blocks.length} blocks`}>
        <article>
          {blocks.map((block, index) => createElement(block.tag, { key: index, "data-source-path": index, tabIndex: 0 }, block.text))}
        </article>
      </EditorPreview>
    </div>
  );
}
