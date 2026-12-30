import { useState } from "react";
import { Calendar } from "../../.generated/react/components/vitehub/calendar/index.ts";
import { Checkbox } from "../../.generated/react/components/vitehub/checkbox/index.ts";
import { Combobox } from "../../.generated/react/components/vitehub/combobox/index.ts";
import type { ComboboxValue } from "../../.generated/react/components/vitehub/combobox/index.ts";
import { DateInput } from "../../.generated/react/components/vitehub/date-input/index.ts";
import { NumberInput } from "../../.generated/react/components/vitehub/number-input/index.ts";
import { RadioGroup } from "../../.generated/react/components/vitehub/radio-group/index.ts";
import { Select } from "../../.generated/react/components/vitehub/select/index.ts";
import { Switch } from "../../.generated/react/components/vitehub/switch/index.ts";
import { TagsInput } from "../../.generated/react/components/vitehub/tags-input/index.ts";
import { TimeInput } from "../../.generated/react/components/vitehub/time-input/index.ts";

const items = ["alpha", "beta"];
const refuse = () => {};

export function ControlledControlsExample() {
  const [text, setText] = useState<string | null>("beta");
  const [day, setDay] = useState<string | null>("2026-11-05");
  const [time, setTime] = useState<string | null>("09:30");
  const [count, setCount] = useState<number | null>(3);

  function clear() {
    setText(null);
    setDay(null);
    setTime(null);
    setCount(null);
  }

  return (
    <div data-slot="example-controlled-controls" style={{ display: "flex", gap: "1rem" }}>
      <form aria-label="refused" style={{ display: "flex", flexDirection: "column", gap: "0.5rem", width: "18rem" }}>
        <Switch name="switch" value="on" checked onCheckedChange={refuse} label="Switch" />
        <Checkbox name="checkbox" value="yes" checked onCheckedChange={refuse} label="Checkbox" />
        <RadioGroup name="radio" items={items} value="beta" onValueChange={refuse} aria-label="Radio" />
        <Select name="select" items={items} value="beta" onValueChange={refuse} aria-label="Select" />
        <Combobox name="combobox" items={items} value="beta" onValueChange={refuse} aria-label="Combobox" />
        <DateInput name="date" value="2026-11-05" onValueChange={refuse} aria-label="Date" />
        <TimeInput name="time" value="09:30" onValueChange={refuse} aria-label="Time" />
        <NumberInput name="number" value={3} onValueChange={refuse} aria-label="Number" />
        <TagsInput name="tags" value={items} onValueChange={refuse} aria-label="Tags" />
        <Calendar value="2026-11-05" onValueChange={refuse} />
      </form>
      <form aria-label="cleared" style={{ display: "flex", flexDirection: "column", gap: "0.5rem", width: "18rem" }}>
        <button type="button" onClick={clear}>Clear</button>
        <RadioGroup value={text} onValueChange={setText} name="radio" items={items} aria-label="Radio" />
        <Select value={text} onValueChange={(next) => setText(next === null ? null : String(next))} name="select" items={items} aria-label="Select" />
        <Combobox value={text} onValueChange={(next: ComboboxValue) => setText(typeof next === "string" ? next : null)} name="combobox" items={items} aria-label="Combobox" />
        <DateInput value={day} onValueChange={setDay} name="date" aria-label="Date" />
        <TimeInput value={time} onValueChange={setTime} name="time" aria-label="Time" />
        <NumberInput value={count} onValueChange={setCount} name="number" aria-label="Number" />
        <Calendar value={day} onValueChange={setDay} />
      </form>
    </div>
  );
}
