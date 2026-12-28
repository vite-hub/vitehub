import { useState } from "react";
import { Checkbox } from "../../checkbox/react/index.ts";
import type { CheckboxValue } from "../../checkbox/react/index.ts";

export function CheckboxExample() {
  const [terms, setTerms] = useState<CheckboxValue>(false);
  return (
    <div data-slot="example-checkbox" style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
      <Checkbox checked={terms} onCheckedChange={setTerms} label="I accept the terms" />
      <Checkbox defaultChecked label="Run migrations" description="Before the new version takes traffic." />
      <Checkbox defaultChecked="indeterminate" label="All regions" />
      <Checkbox label="Archived" disabled />
    </div>
  );
}
