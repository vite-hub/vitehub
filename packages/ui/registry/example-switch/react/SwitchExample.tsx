import { useState } from "react";
import { Switch } from "../../switch/react/index.ts";

export function SwitchExample() {
  const [previews, setPreviews] = useState(true);
  return (
    <div data-slot="example-switch" style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
      <Switch checked={previews} onCheckedChange={setPreviews} label="Preview deployments" />
      <Switch size="sm" label="Email me on failure" />
      <Switch defaultChecked label="Locked" disabled />
      <Switch aria-label="Maintenance mode" />
    </div>
  );
}
