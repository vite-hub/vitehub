import { Rocket } from "lucide-react";
import { Icon } from "../../icon/react/index.ts";

export function IconExample() {
  return (
    <div data-slot="example-icon" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem" }}>
      <Icon size="xs"><Rocket /></Icon>
      <Icon size="sm"><Rocket /></Icon>
      <Icon><Rocket /></Icon>
      <Icon size="lg" label="Deployed"><Rocket /></Icon>
    </div>
  );
}
