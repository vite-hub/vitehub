import { useRef } from "react";
import { Checkbox } from "../../.generated/react/components/vitehub/checkbox/index.ts";
import { Combobox } from "../../.generated/react/components/vitehub/combobox/index.ts";
import { DateInput } from "../../.generated/react/components/vitehub/date-input/index.ts";
import { NumberInput } from "../../.generated/react/components/vitehub/number-input/index.ts";
import { RadioGroup } from "../../.generated/react/components/vitehub/radio-group/index.ts";
import { Select } from "../../.generated/react/components/vitehub/select/index.ts";
import { Switch } from "../../.generated/react/components/vitehub/switch/index.ts";
import { TagsInput } from "../../.generated/react/components/vitehub/tags-input/index.ts";
import { TimeInput } from "../../.generated/react/components/vitehub/time-input/index.ts";

const kinds = ["value", "empty", "disabled"];
const items = ["alpha", "beta"];

export function FormControlsExample() {
  const tags = useRef<HTMLInputElement>(null);
  return (
    <div data-slot="example-form-controls" style={{ display: "flex", gap: "1rem" }}>
      {kinds.map((kind) => (
        <form key={kind} aria-label={kind} style={{ display: "flex", flexDirection: "column", gap: "0.5rem", width: "18rem" }}>
          <Switch name="switch" value="on" defaultChecked={kind !== "empty"} disabled={kind === "disabled"} label="Switch" />
          <Checkbox name="checkbox" value="yes" defaultChecked={kind !== "empty"} disabled={kind === "disabled"} label="Checkbox" />
          <RadioGroup name="radio" items={items} defaultValue={kind === "empty" ? undefined : "beta"} disabled={kind === "disabled"} aria-label="Radio" />
          <Select name="select" items={items} defaultValue={kind === "empty" ? undefined : "beta"} disabled={kind === "disabled"} aria-label="Select" />
          <Combobox name="combobox" items={items} defaultValue={kind === "empty" ? undefined : "beta"} disabled={kind === "disabled"} aria-label="Combobox" />
          <Combobox name="comboboxes" items={items} multiple defaultValue={kind === "empty" ? undefined : items} disabled={kind === "disabled"} aria-label="Comboboxes" />
          <DateInput name="date" defaultValue={kind === "empty" ? undefined : "2026-11-05"} disabled={kind === "disabled"} aria-label="Date" />
          <TimeInput name="time" defaultValue={kind === "empty" ? undefined : "09:30"} disabled={kind === "disabled"} aria-label="Time" />
          <NumberInput name="number" defaultValue={kind === "empty" ? undefined : 3} disabled={kind === "disabled"} aria-label="Number" />
          <TagsInput ref={kind === "value" ? tags : undefined} name="tags" defaultValue={kind === "empty" ? undefined : items} disabled={kind === "disabled"} aria-label="Tags" />
        </form>
      ))}
      <button type="button" onClick={() => tags.current?.focus()}>Focus the tags</button>
    </div>
  );
}
