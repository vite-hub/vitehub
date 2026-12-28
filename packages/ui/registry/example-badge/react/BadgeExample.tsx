import { Badge } from "../../badge/react/index.ts";

export function BadgeExample() {
  return (
    <div data-slot="example-badge" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem" }}>
      <Badge label="Draft" />
      <Badge tone="success" label="Live" />
      <Badge tone="warning" variant="outline" label="Pending" />
      <Badge tone="error" variant="solid" label="Failed" />
      <Badge tone="info" size="sm" label="Beta" />
    </div>
  );
}
