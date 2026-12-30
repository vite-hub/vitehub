"use client";

import { useState } from "react";
import { DocumentEditor } from "../../document-editor/react/index.ts";
import { MarkdownEditor } from "../../markdown-editor/react/index.ts";

export function DocumentEditorExample() {
  const [markdown, setMarkdown] = useState("# Release notes\n\nThe calendar now shows the last day of the month.\n");
  return (
    <div data-slot="example-document-editor">
      <DocumentEditor value={markdown} onValueChange={setMarkdown} title="Calendar" sourceToggle>
        <MarkdownEditor value={markdown} onValueChange={setMarkdown} />
      </DocumentEditor>
    </div>
  );
}
