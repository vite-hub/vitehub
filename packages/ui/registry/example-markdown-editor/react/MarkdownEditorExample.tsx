"use client";

import { useState } from "react";
import { MarkdownEditor } from "../../markdown-editor/react/index.ts";

export function MarkdownEditorExample() {
  const [markdown, setMarkdown] = useState("# Release notes\n\nSelect text to format it, or type **/** on an empty line to add a block.\n");
  return (
    <div data-slot="example-markdown-editor" style={{ display: "flex", flexDirection: "column", gap: "0.75rem", minWidth: 0, maxWidth: "36rem" }}>
      <MarkdownEditor value={markdown} onValueChange={setMarkdown} style={{ border: "1px solid var(--vh-border)", borderRadius: "var(--vh-radius)", padding: "0.75rem 1rem 0.75rem 2rem", minHeight: "8rem" }} />
      <pre data-slot="example-markdown-editor-output" style={{ fontSize: "0.75rem", margin: 0, whiteSpace: "pre-wrap" }}>{markdown}</pre>
    </div>
  );
}
