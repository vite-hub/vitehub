"use client";

import { DocumentHeader, DocumentHeaderRow } from "../../document-header/react/index.ts";

export function DocumentHeaderExample() {
  return (
    <div data-slot="example-document-header">
      <DocumentHeader title="Release notes" more={<DocumentHeaderRow label="Slug">release-notes</DocumentHeaderRow>}>
        <DocumentHeaderRow label="Author">Ada Lovelace</DocumentHeaderRow>
      </DocumentHeader>
    </div>
  );
}
