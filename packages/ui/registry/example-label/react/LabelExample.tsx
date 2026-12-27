import { Input } from "../../input/react/index.ts";
import { Label } from "../../label/react/index.ts";

export function LabelExample() {
  return (
    <div data-slot="example-label" style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "24rem" }}>
      <Label htmlFor="example-label-email" label="Email" />
      <Input id="example-label-email" type="email" placeholder="you@example.com" />
    </div>
  );
}
