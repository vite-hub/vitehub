import { useState } from "react";
import { Input } from "../../input/react/index.ts";

export function InputExample() {
  const [name, setName] = useState("");
  return (
    <div data-slot="example-input" style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "24rem" }}>
      <Input value={name} onValueChange={setName} aria-label="Project name" placeholder="my-app" />
      <Input size="sm" aria-label="Search" placeholder="Search" />
      <Input aria-label="Domain" defaultValue="app.example.com" invalid />
      <Input aria-label="Region" defaultValue="auto" disabled />
    </div>
  );
}
