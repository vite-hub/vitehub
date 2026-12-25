import { Globe, History, ListTree, Star } from "lucide-react";
import { useRef, useState } from "react";
import { Workbench } from "../../.generated/react/components/vitehub/workbench/index.ts";
import type { WorkbenchExposed, WorkbenchSurface } from "../../.generated/react/components/vitehub/workbench/index.ts";

const frame = { height: "22rem", contain: "layout", overflow: "hidden" } as const;
const three: WorkbenchSurface[] = [
  { id: "browser", label: "Browser", icon: Globe, shortcut: "b" },
  { id: "outline", label: "Outline", icon: ListTree, shortcut: "o" },
  { id: "history", label: "History", icon: History, shortcut: "h" },
];
const one: WorkbenchSurface[] = [{ id: "browser", label: "Browser", icon: Globe }];
const many: WorkbenchSurface[] = Array.from({ length: 10 }, (_, index) => ({ id: `tab-${index + 1}`, label: `Tab number ${index + 1}`, icon: Star }));
const none: WorkbenchSurface[] = [];

export function WorkbenchStatesExample() {
  const [surface, setSurface] = useState<string | null>("browser");
  const [open, setOpen] = useState(true);
  const [changes, setChanges] = useState(0);
  const [rest, setRest] = useState(three);
  const handle = useRef<WorkbenchExposed>(null);
  return (
    <div data-slot="example-workbench-states">
      <div data-slot="example-one" style={frame}>
        <Workbench surfaces={one} defaultPanelOpen defaultSurface="browser" renderSurface={({ surface: item }) => <label>{item.label} <input data-surface={item.id} /></label>}>
          <main>Editor</main>
        </Workbench>
      </div>
      <div data-slot="example-many" style={{ ...frame, width: "30rem" }}>
        <Workbench surfaces={many} defaultPanelOpen defaultSurface="tab-8" renderSurface={({ surface: item }) => <p>{item.label}</p>}>
          <main>Editor</main>
        </Workbench>
      </div>
      <div data-slot="example-none" style={frame}>
        <Workbench surfaces={none} defaultPanelOpen>
          <main>Editor</main>
        </Workbench>
      </div>
      <div data-slot="example-parts" style={frame}>
        <Workbench
          surfaces={three}
          floatingToggle
          panelLabel="Tools"
          launcher={<p data-slot="example-launcher">Pick a tool</p>}
          panel-controls={<button type="button" data-slot="example-control">Control</button>}
          renderSurface={({ surface: item }) => <p>{item.label}</p>}
        >
          <main>Editor</main>
        </Workbench>
      </div>
      <div data-slot="example-bound" style={frame}>
        <button type="button" data-slot="example-pick" onClick={() => setSurface("history")}>Pick history</button>
        <button type="button" data-slot="example-toggle" onClick={() => setOpen(!open)}>Toggle</button>
        <p data-slot="example-log">{`Surface ${surface ?? "none"}, panel ${open ? "open" : "closed"}, changes ${changes}`}</p>
        <Workbench
          surfaces={three}
          surface={surface}
          onSurfaceChange={(next) => {
            setSurface(next);
            setChanges((count) => count + 1);
          }}
          panelOpen={open}
          onPanelOpenChange={setOpen}
          surface-browser={<label>Browser <input data-surface="browser" /></label>}
          surface-outline={<p>Outline tree</p>}
          renderSurface={({ surface: item }) => <p>{`${item.label} list`}</p>}
        >
          <main>Editor</main>
        </Workbench>
      </div>
      <div data-slot="example-float" style={frame}>
        <Workbench surfaces={three} floatable defaultPanelOpen defaultSurface="browser" renderSurface={({ surface: item }) => <label>{item.label} <input data-surface={item.id} /></label>}>
          <main>Editor</main>
        </Workbench>
      </div>
      <div data-slot="example-stale" style={frame}>
        <button type="button" data-slot="example-remove" onClick={() => setRest(three.filter(item => item.id !== "outline"))}>Remove Outline</button>
        <Workbench ref={handle} surfaces={rest} home="browser" defaultPanelOpen defaultSurface="outline" renderSurface={({ surface: item }) => <p>{item.label}</p>}>
          <main>Editor</main>
        </Workbench>
      </div>
      <div data-slot="example-home" style={frame}>
        <Workbench surfaces={three} home="browser" floatable defaultPanelOpen defaultSurface="outline" renderSurface={({ surface: item }) => <label>{`${item.label} home surface`} <input data-surface={item.id} /></label>}>
          <main>Editor</main>
        </Workbench>
      </div>
    </div>
  );
}
