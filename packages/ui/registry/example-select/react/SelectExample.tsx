import { useState } from "react";
import { Select } from "../../select/react/index.ts";

const regions = [
  { label: "Automatic", value: "auto", description: "The closest region to your users" },
  { label: "Frankfurt", value: "fra" },
  { label: "Virginia", value: "iad" },
  { label: "Tokyo", value: "nrt", disabled: true },
];

export function SelectExample() {
  const [region, setRegion] = useState<string | number | null>("auto");
  return (
    <div data-slot="example-select" style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "16rem" }}>
      <Select value={region} onValueChange={setRegion} items={regions} aria-label="Region" />
      <Select items={["Production", "Preview"]} size="sm" placeholder="Environment" aria-label="Environment" />
      <Select items={["Nightly"]} variant="ghost" defaultValue="Nightly" aria-label="Channel" />
      <Select items={["Node"]} placeholder="Runtime" aria-label="Runtime" invalid />
    </div>
  );
}
