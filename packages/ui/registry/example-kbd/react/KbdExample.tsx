import { Kbd, KbdGroup } from "../../kbd/react/index.ts";

export function KbdExample() {
  return (
    <div data-slot="example-kbd" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem" }}>
      <KbdGroup>
        <Kbd label="Ctrl" />
        <Kbd label="K" />
      </KbdGroup>
      <Kbd size="sm" label="Esc" />
    </div>
  );
}
