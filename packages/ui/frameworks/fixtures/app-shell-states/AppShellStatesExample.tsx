import { Rocket } from "lucide-react";
import { useState } from "react";
import type { ComponentProps } from "react";
import { AppShell } from "../../.generated/react/components/vitehub/app-shell/index.ts";
import type { AppShellGroup } from "../../.generated/react/components/vitehub/app-shell/index.ts";

const frame = { contain: "layout", height: "16rem", overflow: "hidden" };
const groups: AppShellGroup[] = [
  { items: [{ title: "Deploys", href: "#deploys", icon: Rocket, badge: "new" }, { title: "Plain" }] },
  { label: "More", items: [{ title: "Settings", children: [{ title: "General", href: "#general" }, { title: "Domains", href: "#domains" }] }] },
];

function Link({ to, ...rest }: ComponentProps<"a"> & { to?: string }) {
  return <a {...rest} href={to} data-link="" />;
}

export function AppShellStatesExample() {
  const [collapsed, setCollapsed] = useState(true);
  const [current, setCurrent] = useState("#deploys");
  const [asked, setAsked] = useState(0);
  return (
    <div data-slot="example-app-shell-states">
      <button data-slot="example-parent" type="button" onClick={() => setCollapsed(!collapsed)}>{collapsed ? "Parent: collapsed" : "Parent: open"}</button>
      <div data-slot="example-bound" style={frame}>
        <AppShell
          title="Bound"
          groups={groups}
          current={current}
          collapsed={collapsed}
          onCollapsedChange={setCollapsed}
          logo={<span data-slot="example-logo">L</span>}
          header={<h2 data-slot="example-header">{current}</h2>}
          actions={<button data-slot="example-go" type="button" onClick={() => setCurrent("#domains")}>Go to domains</button>}
          footer={<span data-slot="example-footer">Footer</span>}
        >
          <p>Bound</p>
        </AppShell>
      </div>
      <div data-slot="example-linked" style={frame}>
        <AppShell title="Linked" heading="Linked" groups={groups} current="#deploys" link={Link} defaultCollapsed>
          <p>Linked</p>
        </AppShell>
      </div>
      <div data-slot="example-refused" style={frame}>
        <AppShell title="Refused" heading="Refused" groups={groups} collapsed onCollapsedChange={() => setAsked((count) => count + 1)}>
          <p data-slot="example-asked">{`Asked ${asked}`}</p>
        </AppShell>
      </div>
    </div>
  );
}
