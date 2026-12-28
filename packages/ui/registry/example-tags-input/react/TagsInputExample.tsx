import { useState } from "react";
import { TagsInput } from "../../tags-input/react/index.ts";

export function TagsInputExample() {
  const [domains, setDomains] = useState(["app.example.com", "www.example.com"]);
  return (
    <div data-slot="example-tags-input" style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "24rem" }}>
      <TagsInput value={domains} onValueChange={setDomains} placeholder="Add a domain" aria-label="Domains" addOnPaste />
      <TagsInput defaultValue={["DEBUG"]} size="sm" placeholder="Add a key" aria-label="Keys" />
    </div>
  );
}
