import { Plus } from "lucide-react";
import { Button } from "../../button/react/index.ts";

export function ButtonExample() {
  return (
    <div data-slot="example-button" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem" }}>
      <Button variant="solid" label="Deploy" />
      <Button label="Cancel" />
      <Button variant="soft" label="Preview" />
      <Button variant="ghost" label="Skip" />
      <Button variant="link" label="Learn more" />
      <Button variant="destructive" label="Delete" />
      <Button size="sm" label="Small" icon={<Plus aria-hidden="true" />} />
      <Button aria-label="Add project" size="sm"><Plus aria-hidden="true" /></Button>
      <Button variant="solid" label="Saving" loading />
    </div>
  );
}
