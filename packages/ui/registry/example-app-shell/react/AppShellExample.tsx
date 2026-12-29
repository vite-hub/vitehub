import { House, Rocket, Settings } from "lucide-react";
import { AppShell } from "../../app-shell/react/index.ts";
import type { AppShellGroup } from "../../app-shell/react/index.ts";

const groups: AppShellGroup[] = [
  {
    label: "Project",
    items: [
      { title: "Overview", href: "#overview", icon: House },
      { title: "Deploys", href: "#deploys", icon: Rocket, badge: 12 },
      { title: "Settings", icon: Settings, children: [{ title: "General", href: "#general" }, { title: "Domains", href: "#domains" }] },
    ],
  },
];

export function AppShellExample() {
  return (
    <div data-slot="example-app-shell" style={{ contain: "layout", height: "28rem", overflow: "hidden", border: "1px solid var(--border)", borderRadius: "calc(var(--vh-radius) * 1.5)" }}>
      <AppShell title="My app" heading="Overview" groups={groups} current="#overview">
        <p style={{ margin: 0 }}>The project runs on Cloudflare.</p>
      </AppShell>
    </div>
  );
}
