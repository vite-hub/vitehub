import { Status } from "../../status/react/index.ts";

export function StatusExample() {
  return (
    <div data-slot="example-status" style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
      <Status label="Idle" />
      <Status tone="success" label="Deployed" />
      <Status tone="warning" label="Building" pulse />
      <Status tone="error" label="Failed" colored />
      <Status tone="info" label="Queued" size="md" />
      <Status tone="success" />
    </div>
  );
}
