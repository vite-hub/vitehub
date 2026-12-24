import { Globe, History, ListTree } from "lucide-react";
import "../workbench-example.css";
import { Workbench } from "../../workbench/react/index.ts";
import type { WorkbenchSurface } from "../../workbench/react/index.ts";

const surfaces: WorkbenchSurface[] = [
  { id: "browser", label: "Browser", icon: Globe, shortcut: "b" },
  { id: "outline", label: "Outline", icon: ListTree, shortcut: "o" },
  { id: "history", label: "History", icon: History, shortcut: "h" },
];

export function WorkbenchExample() {
  return (
    <div data-slot="example-workbench" className="example-workbench">
      <Workbench
        surfaces={surfaces}
        defaultSurface="browser"
        defaultPanelOpen
        renderSurface={({ surface }) => <label>{surface.label} <input data-surface={surface.id} /></label>}
      >
        <main>Editor</main>
      </Workbench>
    </div>
  );
}
