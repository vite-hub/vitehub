import { useState } from "react";
import { DocumentEditor } from "../../.generated/react/components/vitehub/document-editor/index.ts";
import type { DocumentEditorMode } from "../../.generated/react/components/vitehub/document-editor/index.ts";
import { DocumentHeaderRow } from "../../.generated/react/components/vitehub/document-header/index.ts";

export function DocumentEditorStatesExample() {
  const [markdown, setMarkdown] = useState("# Hello\n");
  const [mode, setMode] = useState<DocumentEditorMode>("rich");
  const [expandedLog, setExpandedLog] = useState<string[]>([]);
  const [localLog, setLocalLog] = useState<string[]>([]);
  const [refused, setRefused] = useState<string[]>([]);
  return (
    <div data-slot="example-document-editor" style={{ maxWidth: "36rem" }}>
      <div data-slot="example-bare">
        <DocumentEditor><div data-slot="example-own-editor">Own editor</div></DocumentEditor>
      </div>
      <div data-slot="example-full">
        <DocumentEditor
          value={markdown}
          onValueChange={setMarkdown}
          mode={mode}
          onModeChange={setMode}
          title="Release notes"
          sourceToggle
          onExpandedChange={expanded => setExpandedLog(list => [...list, String(expanded)])}
          eyebrow={<span data-slot="example-eyebrow">Blog / Drafts</span>}
          actions={<button type="button">Publish</button>}
          properties={<DocumentHeaderRow label="Author">Ada Lovelace</DocumentHeaderRow>}
          more={<DocumentHeaderRow label="Slug">release-notes</DocumentHeaderRow>}
        >
          <div data-slot="example-own-editor">{markdown}</div>
        </DocumentEditor>
        <output data-slot="example-value">{`Markdown: ${markdown.trim()}, mode: ${mode}`}</output>
        <output data-slot="example-expanded">{`Expanded: ${expandedLog.join(", ")}`}</output>
      </div>
      <div data-slot="example-local">
        <DocumentEditor
          defaultValue="Draft"
          defaultMode="source"
          sourceToggle
          modeLabel="View"
          richLabel="Page"
          sourceLabel="Text"
          onValueChange={next => setLocalLog(list => [...list, `value ${next}`])}
          onModeChange={next => setLocalLog(list => [...list, `mode ${next}`])}
        >
          <div data-slot="example-own-editor">Page view</div>
        </DocumentEditor>
        <output data-slot="example-local-log">{`Local: ${localLog.join(", ")}`}</output>
      </div>
      <div data-slot="example-refused">
        <DocumentEditor
          value="Fixed"
          mode="source"
          sourceToggle
          title="Refused"
          expanded={false}
          onValueChange={next => setRefused(list => [...list, `value ${next}`])}
          onModeChange={next => setRefused(list => [...list, `mode ${next}`])}
          onExpandedChange={next => setRefused(list => [...list, `expanded ${next}`])}
          more={<DocumentHeaderRow label="Id">7</DocumentHeaderRow>}
        >
          <div data-slot="example-own-editor">Fixed page</div>
        </DocumentEditor>
        <output data-slot="example-refused-log">{`Asked: ${refused.join(", ")}`}</output>
      </div>
      <div data-slot="example-slots">
        <DocumentEditor
          defaultValue="Source text"
          defaultMode="source"
          sourceToggle
          toolbar={({ mode: current }) => <span data-slot="example-toolbar">{`Toolbar in ${current}`}</span>}
          source={<pre data-slot="example-source">Whole file</pre>}
        >
          <div data-slot="example-own-editor">Page view</div>
        </DocumentEditor>
      </div>
      <div data-slot="example-body">
        <DocumentEditor defaultMode="source" body={({ mode: current }) => <p data-slot="example-own-body">{`Own ${current} body`}</p>} />
      </div>
    </div>
  );
}
