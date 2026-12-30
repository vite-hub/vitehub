import { useState } from "react";
import { DocumentHeader, DocumentHeaderRow } from "../../.generated/react/components/vitehub/document-header/index.ts";

export function DocumentHeaderStatesExample() {
  const [changes, setChanges] = useState<string[]>([]);
  const [refused, setRefused] = useState<string[]>([]);
  return (
    <div data-slot="example-document-header" style={{ maxWidth: "36rem" }}>
      <div data-slot="example-bare"><DocumentHeader /></div>
      <div data-slot="example-title"><DocumentHeader title="Only a title" className="example-class" /></div>
      <div data-slot="example-heading"><DocumentHeader title={<h2 data-slot="example-heading-text">Custom heading</h2>} /></div>
      <div data-slot="example-actions"><DocumentHeader title="With actions" actions={<button type="button">Share</button>} /></div>
      <div data-slot="example-primary">
        <DocumentHeader title="Primary only"><DocumentHeaderRow label="Author">Ada Lovelace</DocumentHeaderRow></DocumentHeader>
      </div>
      <div data-slot="example-more">
        <DocumentHeader title="More only" more={<DocumentHeaderRow label="Slug">welcome</DocumentHeaderRow>} />
      </div>
      <div data-slot="example-full">
        <DocumentHeader
          title="Welcome to the blog"
          onExpandedChange={(expanded) => setChanges((list) => [...list, String(expanded)])}
          eyebrow={<span data-slot="example-eyebrow">Blog / Drafts</span>}
          actions={<button type="button">Share</button>}
          more={(
            <>
              <DocumentHeaderRow label="Slug" error="Slug is taken" control="slug"><input id="slug" defaultValue="welcome" /></DocumentHeaderRow>
              <DocumentHeaderRow label="Summary" missing>Not set</DocumentHeaderRow>
            </>
          )}
        >
          <DocumentHeaderRow label="Author" control="author" description="Who wrote it" icon={<b data-slot="example-row-icon">@</b>} label-trailing={<i data-slot="example-trailing">*</i>}>
            <input id="author" defaultValue="Ada Lovelace" />
          </DocumentHeaderRow>
          <DocumentHeaderRow label="Date" wide>12 March 2026</DocumentHeaderRow>
        </DocumentHeader>
        <output data-slot="example-changes">{`Changes: ${changes.join(", ")}`}</output>
      </div>
      <div data-slot="example-labels">
        <DocumentHeader title="Custom words" moreLabel="Show details" lessLabel="Hide details" defaultExpanded more={<DocumentHeaderRow label="Id">42</DocumentHeaderRow>} />
      </div>
      <div data-slot="example-controlled">
        <DocumentHeader title="Controlled" expanded={false} onExpandedChange={(expanded) => setRefused((list) => [...list, String(expanded)])} more={<DocumentHeaderRow label="Id">7</DocumentHeaderRow>} />
        <output data-slot="example-refused">{`Asked: ${refused.join(", ")}`}</output>
      </div>
    </div>
  );
}
