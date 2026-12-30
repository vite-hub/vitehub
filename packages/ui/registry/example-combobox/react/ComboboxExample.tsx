import { useState } from "react";
import { Combobox } from "../../combobox/react/index.ts";
import type { ComboboxCreateEvent, ComboboxValue } from "../../combobox/react/index.ts";

const people = [
  { label: "Maria", value: "maria", description: "Owner" },
  { label: "Kenji", value: "kenji", description: "Member" },
  { label: "Ada", value: "ada", description: "Member" },
];

export function ComboboxExample() {
  const [owner, setOwner] = useState<ComboboxValue>("maria");
  const [labels, setLabels] = useState(["bug", "docs", "feature"]);
  const [selected, setSelected] = useState<ComboboxValue>(["bug"]);

  function create({ query }: ComboboxCreateEvent) {
    setLabels([...labels, query]);
    setSelected([...(Array.isArray(selected) ? selected : []), query]);
  }

  return (
    <div data-slot="example-combobox" style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "20rem" }}>
      <Combobox value={owner} onValueChange={setOwner} items={people} placeholder="Search people" aria-label="Owner" />
      <Combobox value={selected} onValueChange={setSelected} items={labels} multiple creatable placeholder="Add a label" aria-label="Labels" onCreate={create} />
    </div>
  );
}
