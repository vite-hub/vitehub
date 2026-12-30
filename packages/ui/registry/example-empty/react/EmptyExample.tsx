import { FolderOpen } from "lucide-react";
import { Button } from "../../button/react/index.ts";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../../empty/react/index.ts";

export function EmptyExample() {
  return (
    <div data-slot="example-empty" style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "24rem" }}>
      <Empty variant="outline">
        <EmptyHeader>
          <EmptyMedia><FolderOpen aria-hidden="true" /></EmptyMedia>
          <EmptyTitle>No projects yet</EmptyTitle>
          <EmptyDescription>Deploy an app to see it here.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="solid" size="sm" label="New project" />
        </EmptyContent>
      </Empty>
    </div>
  );
}
