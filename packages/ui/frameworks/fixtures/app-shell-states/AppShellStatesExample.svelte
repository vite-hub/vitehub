<script lang="ts">
  import Rocket from "@lucide/svelte/icons/rocket";
  import { AppShell, type AppShellGroup } from "../../.generated/svelte/components/vitehub/app-shell/index.ts";
  import Link from "./Link.svelte";

  let collapsed = $state(true);
  let current = $state("#deploys");
  let asked = $state(0);
  const frame = "contain: layout; height: 16rem; overflow: hidden";
  const groups: AppShellGroup[] = [
    { items: [{ title: "Deploys", href: "#deploys", icon: Rocket, badge: "new" }, { title: "Plain" }] },
    { label: "More", items: [{ title: "Settings", children: [{ title: "General", href: "#general" }, { title: "Domains", href: "#domains" }] }] },
  ];
</script>

{#snippet logo()}<span data-slot="example-logo">L</span>{/snippet}
{#snippet header()}<h2 data-slot="example-header">{current}</h2>{/snippet}
{#snippet actions()}<button data-slot="example-go" type="button" onclick={() => { current = "#domains"; }}>Go to domains</button>{/snippet}
{#snippet footer()}<span data-slot="example-footer">Footer</span>{/snippet}

<div data-slot="example-app-shell-states">
  <button data-slot="example-parent" type="button" onclick={() => { collapsed = !collapsed; }}>{collapsed ? "Parent: collapsed" : "Parent: open"}</button>
  <div data-slot="example-bound" style={frame}>
    <AppShell title="Bound" {groups} {current} bind:collapsed {logo} {header} {actions} {footer}>
      <p>Bound</p>
    </AppShell>
  </div>
  <div data-slot="example-linked" style={frame}>
    <AppShell title="Linked" heading="Linked" {groups} current="#deploys" link={Link} defaultCollapsed>
      <p>Linked</p>
    </AppShell>
  </div>
  <div data-slot="example-refused" style={frame}>
    <AppShell title="Refused" heading="Refused" {groups} bind:collapsed={() => true, () => { asked += 1; }}>
      <p data-slot="example-asked">Asked {asked}</p>
    </AppShell>
  </div>
</div>
