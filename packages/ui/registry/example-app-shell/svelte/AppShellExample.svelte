<script lang="ts">
  import House from "@lucide/svelte/icons/house";
  import Rocket from "@lucide/svelte/icons/rocket";
  import Settings from "@lucide/svelte/icons/settings";
  import { AppShell } from "../../app-shell/svelte/index.ts";
  import type { AppShellGroup } from "../../app-shell/svelte/index.ts";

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
</script>

<div data-slot="example-app-shell" style="contain: layout; height: 28rem; overflow: hidden; border: 1px solid var(--border); border-radius: calc(var(--vh-radius) * 1.5)">
  <AppShell title="My app" heading="Overview" {groups} current="#overview">
    <p style="margin: 0">The project runs on Cloudflare.</p>
  </AppShell>
</div>
