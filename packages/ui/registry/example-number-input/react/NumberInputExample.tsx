import { useState } from "react";
import { NumberInput } from "../../number-input/react/index.ts";

export function NumberInputExample() {
  const [replicas, setReplicas] = useState<number | null>(2);
  return (
    <div data-slot="example-number-input" style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "0.75rem" }}>
      <NumberInput value={replicas} onValueChange={setReplicas} min={1} max={10} aria-label="Replicas" />
      <NumberInput step={0.5} defaultValue={1.5} size="sm" aria-label="Memory in GB" />
      <NumberInput defaultValue={0} aria-label="Retries" invalid />
    </div>
  );
}
