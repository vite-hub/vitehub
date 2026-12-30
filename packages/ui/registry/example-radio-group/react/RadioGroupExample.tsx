import { useState } from "react";
import { RadioGroup } from "../../radio-group/react/index.ts";

const plans = [
  { label: "Hobby", value: "hobby", description: "For side projects" },
  { label: "Team", value: "team", description: "For a team that ships daily" },
  { label: "Enterprise", value: "enterprise", description: "Talk to us", disabled: true },
];

export function RadioGroupExample() {
  const [plan, setPlan] = useState<string | null>("team");
  return (
    <div data-slot="example-radio-group" style={{ display: "flex", flexDirection: "column", gap: "1.25rem", maxWidth: "32rem" }}>
      <RadioGroup value={plan} onValueChange={setPlan} items={plans} aria-label="Plan" />
      <RadioGroup items={["Daily", "Weekly", "Monthly"]} defaultValue="Weekly" orientation="horizontal" aria-label="Frequency" />
      <RadioGroup items={plans} defaultValue="hobby" variant="outline" aria-label="Plan cards" />
    </div>
  );
}
